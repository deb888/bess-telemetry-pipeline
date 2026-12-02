# BESS Telemetry Pipeline - Learning Manual

A teaching guide to `deb888/bess-telemetry-pipeline`: a TypeScript system that ingests
battery energy storage (BESS) / SCADA telemetry over MQTT, validates and normalizes it,
buffers it durably, and writes it to AWS IoT SiteWise. Terraform describes the matching
AWS architecture; LocalStack provides a partial local stand-in.

Read this alongside the code. Every mechanism described below exists in this repository;
where a mechanism is available but not wired into the default CLI path, that is called out
explicitly.

## 0. Verification status (read first)

The following were executed on this machine and passed:

| Command | Result |
| --- | --- |
| `npm install` | Dependencies installed from `package-lock.json` |
| `npm run typecheck` | Passed (strict TypeScript, `NodeNext`, `exactOptionalPropertyTypes`) |
| `npm test` | 7 test files, **25 tests passed** |
| `npm run build` | Passed; output written to `dist/` |
| `npm run e2e:local` | Both scenarios passed: 296 points + 24 duplicates in steady state; 80 points replayed after a full sink outage |
| `npm run verify:terraform` (by a separate agent using a temporary Terraform binary) | `fmt -check`, `init -backend=false`, `validate` passed |

What was **not** executed here:

- No `docker` and no `terraform` binary are installed on this machine, so the live LocalStack
  path and a local `terraform apply` were not run.
- No AWS deployment was performed; no AWS credentials or resources were used.
- `terraform validate` was checked by a separate agent with a temporary binary, not by a
  persistent local Terraform installation.

## 1. What this repo teaches, and an honest reliability statement

This repo is a compact but real implementation of the classic ingestion pattern:

1. Accept untrusted telemetry at the edge.
2. Validate it against a schema and against physical plausibility.
3. Deduplicate using a stable per-point key.
4. Batch writes with bounded latency and bounded memory.
5. Retry transient failures with exponential backoff and jitter.
6. Stop hammering a dead dependency with a circuit breaker.
7. Spill to disk when memory backpressure builds, then store-and-forward.
8. Quarantine poison batches in a dead-letter queue.
9. Drain in-flight work on graceful shutdown.

### No system guarantees 100% uptime or zero delay

An **availability target** (an SLO) is a measurement objective over a time window, not a
promise about any individual request. `99.9%` availability allows about **8.76 hours per
year** of downtime (365 x 24 x 0.001); `99.99%` allows about 52.6 minutes. Those are
budgets, not guarantees: a dependency outage, a bad deploy, a partition, or a human error
can consume the whole budget in one event. This repo implements mechanisms that *improve*
availability; it does not and cannot prove an SLA.

Similarly, end-to-end latency is the sum of: device clock and publish, MQTT delivery, IoT
Rule evaluation, SQS enqueue/dequeue, the flush interval (`flushIntervalMs`, default 250 ms
in `src/config.ts:23`), retry backoff, SiteWise throttling, and network transit. Each term
is variable. **Zero latency is physically impossible**; bounded latency is achievable only
by measuring percentiles and tuning each term (see `latency-critical-systems` concepts).

### What "no data loss" really means here

"No data loss" is achievable *under stated conditions* by combining a durable buffer
(`src/buffering/disk-buffer.ts`) with idempotency (`src/reliability/idempotency.ts`):
a point is written to a file before it is evicted from memory, it stays there until the sink
accepts it, and replaying the same `assetId:propertyId:sequence` key does not create duplicate
measurements. The e2e scenarios prove this for a full simulated outage.

It is still conditional, not absolute:

- The disk buffer fails when its file limit is reached (`maxFiles`, default 100,000).
- Corrupted segment files are dropped on read (`disk-buffer.ts:45-50`).
- The dedupe TTL is 24 hours by default (`idempotency.ts:35`); a replay after expiry can be
  inserted again.
- The SQS DLQ retains messages 14 days (`terraform/sqs.tf:13`); S3 raw objects expire after
  `archive_retention_days` (90 by default, `terraform/s3.tf:48-54`).
- `DynamoSeenStore.put` swallows conditional-write failures (`dynamo-seen-store.ts:34-36`),
  so two *concurrent* duplicates can both be reported as new; sequential replay is the
  supported case.
- The default CLI pipeline uses `MemorySeenStore` and no DLQ (`src/pipeline.ts:31-33`), so
  dedupe is process-local there unless the caller injects `DynamoSeenStore`.

Honest summary: **durability with bounded replay, not a mathematical guarantee**, and
measurable low latency, never zero.

## 2. Domain primer

A **BESS** (Battery Energy Storage System) stores electrical energy in battery racks and
modules. A plant controller charges when energy is cheap or surplus and discharges during
peaks or grid events. Operators need a trustworthy, time-ordered view of the plant.

**SCADA** (Supervisory Control And Data Acquisition) is the industrial control layer that
collects measurements from devices and issues commands. **Telemetry** is the stream of
time-stamped measurements flowing from devices to the control system.

Measurements used by this repo (`simulator.ts:71-80`, `domain/telemetry.ts:55-65`):

| Property | Meaning | Typical value / range here |
| --- | --- | --- |
| `soc` | State of Charge, percent of usable capacity left | 0-100; simulator ~10-95 |
| `soh` | State of Health, capacity vs. original, percent | 0-100; simulator ~96.5 down by rack |
| `voltage` | DC bus/module voltage, volts | 0-1500; simulator ~800 |
| `current` | DC current, amps; sign indicates charge vs. discharge | -3000..3000; simulator +/-220 |
| `temperature_c` | Cell/module temperature, Celsius | -40..90; simulator ~28 |
| `active_power_mw` | Real power, megawatts; negative can mean charging | -100..100; simulator ~12 |
| `reactive_power_mvar` | Reactive power, megavars (in range table, not simulated) | -100..100 |
| `frequency_hz` | Grid frequency, hertz | 45-55; simulator ~50 |
| `cycle_count` | Cumulative equivalent full cycles | 0-100,000; simulator ~1240 |

Why timestamps matter: they order out-of-order arrivals, align battery behavior with grid
events, and let replay restore history without inventing "now" as the measurement time.
Why quality matters: a `BAD` value must be visible to consumers so a controller never acts
on an implausible sensor reading (e.g. `soc: 150` injected by the simulator at
`src/publisher/simulator.ts:72`). Why sequence matters: it gives a stable identity to a
point per device so MQTT at-least-once delivery does not become duplicate history.

## 3. Architecture

```
                         LOCAL / IN-PROCESS PATH
  +---------------+     MQTT topic bess/<plant>/telemetry        +------------------+
  | BessSimulator |  --- (QoS 1, JSON) ----------------------->  | MqttSubscriber   |
  | simulator.ts  |                                              | mqtt/subscriber  |
  +---------------+                                              +--------+---------+
                                                                           | onMessage
                                                                           v
                                                                  +--------+---------+
                                                                  | TelemetryWriter  |
                                                                  | ingest/writer.ts |
                                                                  +---+----+----+----+
                                      +-------------------------------+    |    |
                                      | MemorySeenStore (default)     |    |    |
                                      | or DynamoSeenStore (injected) |    |    |
                                      +-------------------------------+    |    |
                                                                           |    |
                    +--------------------------+   backpressure spill       |    |
                    | DiskBuffer ./.buffer    | <--------------------------+    |
                    | .tmp -> .json rename    | --------------------------> sink
                    +--------------------------+   store-and-forward replay    |
                                                                               v
                                                                  +------------+---------+
                                                                  | FakeSiteWiseSink or    |
                                                                  | AwsSiteWiseSink        |
                                                                  +------------------------+

                         AWS DEPLOYMENT PATH (terraform/)
  Device or simulator --MQTT--> AWS IoT Core (thing/policy/cert)
                                   |
                                   v
                          IoT Rule: SELECT * FROM 'bess/+/telemetry'
                           /          |             \
                          v           v              v
                   S3 archive     SQS ingest      Lambda ingest
                 (raw/yyyy/mm/dd/  (visibility    (writer logic,
                  uuid.json)       = 3x timeout)   batch size 10)
                                        |              |
                                        |        +-----+------+-----------+
                                        |        |            |           |
                                        |   DynamoDB dedupe  DLQ    CloudWatch logs
                                        |   (TTL 24h)     (maxRecv 5)
                                        v
                                  SQS DLQ after 5 receives

  Writer Lambda writes normalized points --> AWS IoT SiteWise
  (asset model -> asset properties, gated by enable_sitewise)
```

Note the two paths are related but not identical. The TypeScript library classes are shared;
the CLI `ingest` command wires `MqttSubscriber` to `TelemetryWriter`, while Terraform
describes an IoT Rule + SQS + Lambda deployment of the same writer concepts. The Lambda
entry point is not present in this checkout (see section 12).

## 4. Data contract

Defined by `telemetryPayloadSchema` and `rawPointSchema` in `src/domain/telemetry.ts:14-30`.
The exact accepted shape:

```json
{
  "schema": "bess.telemetry.v1",
  "plantId": "north-plant",
  "deviceId": "rack-01",
  "timestampMs": 1730000000000,
  "sequence": 7,
  "points": [
    { "property": "soc", "value": 72.4, "quality": "GOOD", "unit": "%", "ts": 1730000000000, "sequence": 7 },
    { "property": "voltage", "value": 801.2 }
  ]
}
```

| Field | Rule |
| --- | --- |
| `schema` | Literal `bess.telemetry.v1`; anything else is rejected |
| `plantId`, `deviceId` | 1-64 chars, `^[a-zA-Z0-9_-]+$` |
| `timestampMs` | Positive integer epoch milliseconds for the whole payload |
| `sequence` | Non-negative integer; monotonically increasing per device expected |
| `points` | Array of 1-256 raw points |
| `points[].property` | 1-64 chars, `^[a-zA-Z][a-zA-Z0-9_]*$` (letters, digits, underscore) |
| `points[].value` | Finite number |
| `points[].quality` | Optional `GOOD` or `BAD` |
| `points[].unit` | Optional string, max 16 chars |
| `points[].ts` | Optional positive integer epoch ms; overrides payload timestamp for that point |
| `points[].sequence` | Optional non-negative integer; overrides payload sequence for that point |

`parseTelemetryPayload` uses zod `safeParse` and throws `TelemetryValidationError` listing
the failing paths (`telemetry.ts:44-53`).

`sequence` is the replay identity; `timestampMs` is the observation time. Keep them
independent: a late-arriving message must retain its original timestamp, and a retransmit
must retain its original sequence, or dedupe and historical accuracy both break.

Normalization (`telemetry.ts:78-118`) produces `TelemetryPoint` objects with:

- `assetId` = `<plantId>/<deviceId>` (e.g. `north-plant/rack-01`)
- `propertyId` = the raw `property`
- `value` = the raw numeric value
- `timestampMs` = `point.ts ?? payload.timestampMs`
- `quality` = `BAD` if the sender said `BAD`, otherwise `assessQuality(property, value)`
- `sequence` = `point.sequence ?? payload.sequence`

## 5. Reliability mechanisms, walk-through

### Schema and plausibility quality checks

`src/domain/telemetry.ts:14-30` validates structure; `assessQuality` at
`telemetry.ts:67-71` compares values with `PLAUSIBLE_RANGES` at `telemetry.ts:55-65`.
Unknown properties are marked `GOOD` (no range exists), so add a range for every new
measurement you care about. The writer records schema/range failures in `stats.invalid`
(`src/ingest/writer.ts:83-92`).

### Clock-skew guards

`MAX_CLOCK_SKEW_MS = 5 min` and `MAX_PAYLOAD_AGE_MS = 24 h` (`telemetry.ts:41-42`).
Payloads more than 5 minutes in the future or more than 24 hours old are rejected entirely
(`telemetry.ts:85-94`); individual points outside the same bounds are skipped and reported
through the optional `onInvalidPoint` callback (`telemetry.ts:96-103`). Note that
`TelemetryWriter` does not pass that callback (`writer.ts:86`), so skipped points are silent
in the default pipeline. Fix device NTP before relaxing these limits.

### Idempotency

`IdempotencyGuard.key` builds `assetId:propertyId:sequence`, sanitizes unsafe characters to
`_`, and truncates at 400 chars (`src/reliability/idempotency.ts:38-42`). `isDuplicate`
checks `has` then `put` with a 24-hour TTL by default (`idempotency.ts:32-49`).
`MemorySeenStore` is an expiring in-process `Map` (`idempotency.ts:8-30`);
`DynamoSeenStore` implements the same interface with `GetItem` plus a conditional `PutItem`
on `dedupe_key` and stores `expires_at` for DynamoDB TTL (`src/ingest/dynamo-seen-store.ts`).
The DynamoDB table declares `dedupe_key` as the hash key and enables TTL on `expires_at`
(`terraform/dynamodb.tf:1-16`). Inject the Dynamo store via `createPipeline({ seenStore })`
for cross-process dedupe; the default is memory-only.

### Exponential backoff with jitter

`retryWithBackoff` (`src/reliability/retry.ts:26-64`):
`exponential = min(maxDelayMs, baseDelayMs * factor ** (attempt - 1))` and
`delayMs = max(0, exponential + (random * 2 - 1) * exponential * jitter)`
(`retry.ts:51-53`). Defaults: `factor = 2`, `jitter = 0.2`. The writer uses 5 attempts,
25 ms base, 2000 ms cap, jitter 0.3 (`writer.ts:152-160`). Jitter prevents synchronized
retry storms when many writers recover at once; `onRetry` and an injectable `sleep` make it
testable without real waiting.

### Circuit breaker

`CircuitBreaker` (`src/reliability/circuit-breaker.ts`) has three states:

| State | Behavior |
| --- | --- |
| `CLOSED` | Calls pass; failures counted, reset to zero on success; opens at `failureThreshold` |
| `OPEN` | Calls immediately throw `CircuitOpenError` until `cooldownMs` elapses |
| `HALF_OPEN` | Derived from `getState()` after cooldown; one trial in flight at a time; needs `successThreshold` successes to close, any failure re-trips |

`createPipeline` configures 5 failures, 5 s cooldown, 2 successes, and logs state changes
as warnings (`src/pipeline.ts:34-41`). The writer also stops retrying while the breaker is
open via `shouldRetry: () => breaker.getState() !== 'OPEN'` (`writer.ts:159`), so a dead sink
fails fast instead of burning retry attempts.

### Batching and flush loop

`TelemetryWriter` accumulates points in memory and flushes on a `setInterval`
(`writer.ts:129-137`) or explicitly via `flush()`. Defaults: `batchSize` 100,
`flushIntervalMs` 250, `maxPending` 10,000, `maxRetryAttempts` 5 (`writer.ts:75-81`).
The timer is `unref()`'d so it does not keep the process alive by itself. `flushing` guards
against overlapping flushes (`writer.ts:140-141`).

### Backpressure and spill-to-disk

`enqueue` pushes to memory and, while the queue exceeds `maxPending`, splices the oldest
points to the front of the buffer and calls `buffer.append` (`writer.ts:117-127`), firing
`onSpill` and a warning log. `DiskBuffer.append` writes `<id>.tmp` then renames to
`<id>.json` (`disk-buffer.ts:28-32`), so readers never see a partially written segment.
IDs start with a 13-digit timestamp, so lexicographic sort preserves chronological order.
`append` refuses new files once `maxFiles` (default 100,000) is reached
(`disk-buffer.ts:24-27`) - a real upper bound you must monitor.

### Store-and-forward and partial-batch requeue

`flush()` reads disk segments **first**, then only enough in-memory points to fill the
batch (`writer.ts:143-148`), so the oldest durable data always goes first. On success it
acknowledges stored segments and increments `written` by the accepted count
(`writer.ts:163-164`). If the sink reports per-entry failures, those points are appended
back to the disk buffer and the warning `partial SiteWise batch; requeued rejected points`
is logged (`writer.ts:165-171`).

When the whole batch fails: with a DLQ configured, the batch is sent to the DLQ and stored
segments are acked (`writer.ts:175-182`); without one, the in-memory part is written back to
disk and segments remain pending for replay (`writer.ts:183-188`). The latter is why the
default CLI path survives an outage without a DLQ.

### Dead-letter queue

`DeadLetterQueue` is an interface (`writer.ts:13-15`). `SqsDeadLetterQueue` sends batches of
10 (the SQS batch API limit) with body `{"reason": "...", "point": {...}}`
(`src/ingest/sqs-dlq.ts:11-24`). Terraform provisions a separate DLQ with 14-day retention
and a redrive policy of `maxReceiveCount = 5` on the main queue (`terraform/sqs.tf`).
Two distinct DLQ layers exist: application-level exhaustion in `writer.flush()` and
SQS-level redrive for messages the Lambda cannot process.

### Graceful shutdown drain

`stop()` clears the flush timer, then loops up to 1000 times calling `flush()` until both
the in-memory queue and the disk buffer are empty (`writer.ts:196-205`). The CLI `ingest`
shutdown handler closes the subscriber, calls `writer.stop()`, logs final stats, and exits
(`src/index.ts:65-72`). There is no hard timeout on that loop: a permanently dead sink can
keep shutdown busy until the loop cap is hit.

## 6. AWS services explained

- **IoT Core**: managed MQTT broker. A *thing* is a device identity; a *policy* grants
  `iot:Connect` / `iot:Publish`; a *certificate* authenticates the thing. `iot.tf` creates
  a thing type, thing, policy (`iot:Connect` on `client/<project>-*`, `iot:Publish` on
  `bess/<project>/telemetry`), an optional certificate from a supplied CSR, and the two
  attachments. The CSR is supplied by the device; the private key never enters Terraform
  state (`terraform/iot.tf:43-50`).
- **IoT Rule**: server-side SQL `SELECT * FROM 'bess/+/telemetry'` fans out to S3, SQS, and
  Lambda (`terraform/iot.tf:69-93`). Lambda invocation is authorized by
  `aws_lambda_permission` with principal `iot.amazonaws.com`, not by a rule-side IAM role.
- **IoT SiteWise**: time-series store for industrial assets. An *asset model* defines
  measurement properties (name, data type, unit); an *asset* is an instance; *hierarchies*
  connect plant -> rack -> module; *property aliases* give writable paths like
  `/bess/bess/plant-01/rack-01/module-01/soc` (`terraform/sitewise.tf:113-118`). The code
  writes via `BatchPutAssetPropertyValue` (`src/ingest/sitewise-client.ts:32-63`), mapping
  epoch ms to `timeInSeconds` + `offsetInNanos` and preserving `quality`.
- **S3**: immutable-ish raw archive `raw/yyyy/mm/dd/<uuid>.json`, versioned, AES256
  encrypted, public access blocked, TLS-only bucket policy, lifecycle expiry after
  `archive_retention_days` (`terraform/s3.tf`).
- **SQS**: decouples the rule from the Lambda. Visibility timeout is `3 x lambda_timeout`
  so a slow invocation does not cause concurrent duplicate processing; redrive to DLQ after
  5 receives (`terraform/sqs.tf`).
- **DynamoDB**: on-demand `dedupe_key` table with TTL on `expires_at`; writes are conditional
  so a key is inserted once (`terraform/dynamodb.tf`, `src/ingest/dynamo-seen-store.ts`).
- **Lambda**: consumes SQS in batches of 10, with environment variables pointing at the
  dedupe table, archive bucket, and DLQ (`terraform/lambda.tf:43-50`). A placeholder zip is
  used when `dist/` is absent so `plan` still works (`lambda.tf:17-25`).
- **IAM least privilege**: the IoT rule role gets only `s3:PutObject` and `sqs:SendMessage`;
  the Lambda role gets specific SQS, DynamoDB, and S3 actions plus
  `AWSLambdaBasicExecutionRole`; SiteWise write policies are attached only when SiteWise is
  enabled (`terraform/iam.tf`).
- **CloudWatch**: Lambda log group `/aws/lambda/<prefix>-ingest` with configurable
  retention (`terraform/lambda.tf:27-30`). The CLI logger emits structured JSON lines with
  `level`, `message`, metadata, and `at` (`src/index.ts:10-12`).

## 7. Terraform guide

| File | What it provisions |
| --- | --- |
| `versions.tf` | Terraform >= 1.5; providers `hashicorp/aws ~> 5.0`, `archive ~> 2.4`, `random ~> 3.5`, `hashicorp/awscc ~> 1.0` |
| `provider.tf` | AWS provider with LocalStack endpoint overrides and dummy creds; `awscc` provider; caller identity, partition, and gated `aws_iot_endpoint` data sources |
| `variables.tf` | All inputs: `project`, `environment`, `aws_region`, `use_localstack`, `enable_iot`, `enable_sitewise`, retention, Lambda settings, sensitive `device_certificate_csr` |
| `locals.tf` | Name prefix, common tags, topic strings, the seven-measurement map, `sitewise_enabled`, and a check that aborts SiteWise + LocalStack combinations |
| `s3.tf` / `sqs.tf` / `dynamodb.tf` | Archive bucket, main and dead-letter queues, dedupe table |
| `iam.tf` | Assume-role documents, least-privilege inline policies, conditional SiteWise policies |
| `iot.tf` | Thing type, thing, policy, optional certificate, attachments, topic rule, Lambda permission |
| `lambda.tf` | Zip sources, log group, Lambda function, SQS event source mapping |
| `sitewise.tf` | Three asset models and three assets with hierarchies, measurements, and aliases |
| `outputs.tf` | Region, bucket, queue URLs, table name, function name, IoT endpoint, SiteWise model ID |

Real AWS workflow (from `terraform/README.md`):

```bash
cd terraform
cp terraform.tfvars.example terraform.tfvars
# edit terraform.tfvars; credentials come from AWS env vars or profiles, never this repo
terraform init
terraform fmt -check -recursive .
terraform validate
terraform plan -out=tfplan
terraform apply tfplan
terraform output
```

Important: **SiteWise resources use the `awscc` provider, not `hashicorp/aws`**
(`terraform/versions.tf:20-25`). `hashicorp/aws` has no SiteWise asset/asset-model
resources. `awscc` models nested items as attribute *lists*, which is why `sitewise.tf`
uses `for` expressions instead of `dynamic` blocks. Set `enable_sitewise = true` only on
real AWS; the guard in `terraform/locals.tf:28-32` fails the plan if `use_localstack` and
`enable_sitewise` are both true, and `local.sitewise_enabled` also requires
`!use_localstack` (`locals.tf:13`). The measurement map in `locals.tf:17-25` contains seven
properties; `cycle_count` is in the data schema but not in the SiteWise model as shipped.
The state backend is local by default - use a remote backend before a team deployment.

## 8. LocalStack guide, with honest limitations

`docker-compose.localstack.yml` runs `localstack/localstack:latest` on port 4566 with
`SERVICES=sts,iam,s3,sqs,dynamodb,lambda,logs,cloudformation,iot`, a health check, a
persistent volume, and an `init-hooks` mount. The checkout does not currently include an
`init-hooks/` directory, so create it if Docker complains about the mount.

```bash
docker compose -f docker-compose.localstack.yml up -d
curl -sf http://localhost:4566/_localstack/health
cd terraform
cp locals.tfvars.local.example locals.tfvars.local
terraform init
terraform plan -var-file=locals.tfvars.local
terraform apply -var-file=locals.tfvars.local
```

Hard limits, stated plainly:

- LocalStack's **AWS IoT Core requires a paid Base plan**, and the **IoT data endpoint
  requires Ultimate**. Without `LOCALSTACK_AUTH_TOKEN`, keep `enable_iot = false` (as in
  `terraform/locals.tfvars.local.example`); this skips things, policies, certificates, and
  the topic rule, and the `aws_iot_endpoint` data source is gated off locally
  (`terraform/provider.tf:52-58`). LocalStack IoT MQTT uses Mosquitto and
  `DescribeEndpoint` when licensed.
- LocalStack **does not implement IoT SiteWise at all**. Keep `enable_sitewise = false`;
  local end-to-end code therefore uses `FakeSiteWiseSink` (`src/ingest/fake-sitewise.ts`)
  instead of `AwsSiteWiseSink`.
- Even licensed LocalStack IAM/S3/Lambda emulation differs from AWS. Treat local applies
  as smoke tests, not proof of a production deployment.
- Docker and Terraform are **not installed on this machine**, so the live LocalStack path
  was provided but not executed here.

The in-process local e2e **was** executed and passed: `npm run e2e:local` (two scenarios)
and `npm test` (25 tests). These exercise the same writer, buffer, dedupe, breaker, and
fake sink in one Node process - no Docker, no AWS, no MQTT network required.

## 9. Step-by-step runbook

Local development:

```bash
cd /home/brucedeb04/MYDEV/bess-telemetry-pipeline-dev
npm install
npm run typecheck
npm test
npm run e2e:local
npm run build
npm run verify:terraform   # prints SKIP here because terraform is absent
```

Publish and ingest against a local broker (e.g. Mosquitto on `localhost:1883`):

```bash
# terminal 1 - ingest worker (writes to ./.buffer, fake sink by default)
npx tsx src/index.ts ingest

# terminal 2 - simulator
npm run simulate

# optional environment overrides
MQTT_URL=mqtt://localhost:1883 MQTT_TOPIC='bess/+/telemetry' \
BESS_PLANT_ID=north-plant BUFFER_DIR=./.buffer \
BATCH_SIZE=100 FLUSH_INTERVAL_MS=250 SITEWISE_SINK_MODE=fake \
npx tsx src/index.ts ingest
```

`SITEWISE_SINK_MODE=aws` selects `AwsSiteWiseSink` using `AWS_REGION` and the ambient AWS
credential chain (`src/index.ts:35-42`). Note there is no `npm run ingest` script; use
`npx tsx src/index.ts ingest` or `node dist/src/index.js ingest`.

Reading stats: the ingest worker logs a JSON line on shutdown containing
`writer.getStats()` (`src/index.ts:68`). Fields are `received`, `duplicates`, `invalid`,
`written`, `failed`, `deadLettered`, `spilled`, `batches` (`writer.ts:43-52`); `received`
counts *accepted* points after dedupe. `writer.pendingInMemory` shows the live queue and
`buffer.pendingCount()` shows durable backlog. In-process callers can supply a `logger` via
`createPipeline({ logger })`; the default pipeline logger is a no-op.

Real AWS deployment and verification:

```bash
cd terraform
cp terraform.tfvars.example terraform.tfvars
# set enable_sitewise = true if you have SiteWise permissions
terraform init && terraform validate
terraform plan -out=tfplan && terraform apply tfplan
terraform output
aws logs tail "/aws/lambda/$(terraform output -raw lambda_function_name)" --follow
aws sqs get-queue-attributes --queue-url "$(terraform output -raw dlq_url)" \
  --attribute-names ApproximateNumberOfMessages
```

Cleanup:

```bash
terraform destroy          # from terraform/ with the same tfvars
docker compose -f docker-compose.localstack.yml down
rm -rf .buffer             # local durable backlog, only when you intend to discard it
```

## 10. Failure drills

Use `FakeSiteWiseSink` options (`failNext`, `failureRate`, `latencyMs`) and
`setFailureRemaining` / `setFailureRate` (`src/ingest/fake-sitewise.ts`) to simulate outages
without AWS. One reusable harness (create it locally, run with `npx tsx <file>` from the repo
root) looks like this:

```ts
import { FakeSiteWiseSink } from './src/ingest/fake-sitewise.js';
import { createPipeline } from './src/pipeline.js';
import { BessSimulator } from './src/publisher/simulator.js';

const sink = new FakeSiteWiseSink({ failNext: 3, latencyMs: 5 });
const pipeline = createPipeline({
  sink,
  bufferDir: './.drill-buffer',
  batchSize: 8,
  flushIntervalMs: 10_000,
  maxRetryAttempts: 1,
  logger: (level, message, meta) => console.log(level, message, meta),
});
const sim = new BessSimulator({ plantId: 'north-plant', faultRate: 0.5, seed: 1, onPublish: () => undefined });
for (let i = 0; i < 20; i++) await pipeline.writer.ingest(sim.tick().payload);
await pipeline.writer.flush();
console.log('during outage', pipeline.writer.getStats(), await pipeline.buffer.pendingCount());
sink.setFailureRemaining(0);
await pipeline.writer.stop();
console.log('after recovery', pipeline.writer.getStats(), sink.totalPoints, await pipeline.buffer.pendingCount());
```

| Drill | How to trigger | What to observe |
| --- | --- | --- |
| Sink failure | `failNext: 50`, `maxRetryAttempts: 2`, call `flush()` | `sink.totalPoints === 0`, `buffer.pendingCount() > 0`, `failed` increases; after `setFailureRemaining(0)` and `stop()`, all points land and buffer is empty |
| Duplicate storm | `faultRate: 0.5` in `BessSimulator` | `stats.duplicates > 0`; accepted points land once; dedupe key is `assetId:propertyId:sequence` |
| Stale / future timestamps | Ingest `{ ...payload, timestampMs: Date.now() - 86_400_001 }` or `+ 600_000` | `stats.invalid` increments and ingestion returns an `error` string mentioning `old` / `future`; a single bad `point.ts` is skipped silently |
| Implausible value | Ingest `points: [{ property: 'soc', value: 150 }]` | Point is accepted but `quality === 'BAD'` (`assessQuality`) |
| Breaker trip | Repeated failing flushes (5 consecutive at `createPipeline` defaults) | `circuit breaker state change` warning `CLOSED -> OPEN`; later flushes throw `CircuitOpenError`; after ~5 s state derives `HALF_OPEN`, two successes close it |
| DLQ path | Inject a `dlq` with a failing sink and `maxRetryAttempts: 1` | Log `batch exhausted retries; moved to DLQ`; `stats.deadLettered` increases and stored segments are acked |
| Backpressure spill | `maxPending: 2` with many ingests | `memory backpressure: spilled points to disk`, `stats.spilled > 0`; `pendingCount()` grows |
| Partial batch | Sink returning `WriteResult.failed` for one point (see `test/unit/writer.test.ts:80-97`) | Log `partial SiteWise batch; requeued rejected points`; rejected point is replayed on a later flush |

## 11. Testing strategy

`vitest.config.ts` uses the Node environment, `test/**/*.test.ts`, 30 s timeouts, and the
`forks` pool. Coverage uses V8 over `src/**/*.ts`.

| File | Focus |
| --- | --- |
| `test/unit/telemetry.test.ts` (6) | Schema rejection, normalization, implausible values, clock skew, per-point bounds |
| `test/unit/retry.test.ts` (4) | First success, capped delays, exhaustion, `onRetry`; injectable `sleep` avoids real waits |
| `test/unit/circuit-breaker.test.ts` (3) | Open at threshold, half-open recovery with `successThreshold`, re-trip |
| `test/unit/idempotency.test.ts` (3) | Replay detection, TTL expiry with injected clock, key sanitization |
| `test/unit/disk-buffer.test.ts` (4) | FIFO append/read/ack, empty batches, corrupt file deletion, file-cap error |
| `test/unit/writer.test.ts` (3) | Duplicate filtering, DLQ move, partial-batch requeue |
| `test/e2e/local-pipeline.test.ts` (2) | Simulator to writer to fake sink with dedupe and outage replay |

`scripts/run-local-e2e.ts` is a separate, assertion-based executable scenario runner
(`npm run e2e:local`) complementing the Vitest e2e file.

To add a test: put a unit test under `test/unit/`, inject clocks/sleeps/fakes rather than
using real time or AWS (see `now`, `sleep`, `SiteWiseSink`, and `SeenStore` injection
points), and run `npm run test:unit -t '<name>'` then `npm test`. For an e2e scenario, add
a case to `test/e2e/local-pipeline.test.ts` or a new scenario in
`scripts/run-local-e2e.ts`. The AWS sinks (`AwsSiteWiseSink`, `DynamoSeenStore`,
`SqsDeadLetterQueue`) are not currently exercised by tests; fake them or use LocalStack
(with its documented limits) rather than a real account in unit tests.

## 12. Production checklist and trade-offs

Before treating this as production-ready:

- **Authentication / certs**: generate real device keys and CSRs outside Terraform and pass
  the CSR as a sensitive variable; rotate certificates; scope each policy to one device
  client ID and topic instead of `<project>-*`. Never commit private keys or tfvars with
  secrets.
- **TLS**: enforce MQTT over TLS with the correct CA and `rejectUnauthorized: true`
  (`src/publisher/mqtt-publisher.ts:13-27`); the S3 bucket already denies non-TLS requests
  (`terraform/s3.tf:62-88`).
- **Lambda entry point**: the Terraform function defaults to handler `index.handler`
  (`terraform/variables.tf:73-77`) and zips `dist/`, but this checkout contains no exported
  Lambda handler and `dist/` has no root `index.js`. Add an SQS-event handler that calls
  `writer.ingest()` / `writer.flush()` before a real apply. Until then the deployed function
  is effectively the placeholder.
- **Durable idempotency in production**: inject `DynamoSeenStore` and
  `SqsDeadLetterQueue`; the default `createPipeline` uses `MemorySeenStore` and no DLQ.
  Consider making the dedupe check-and-set a single conditional write to close the
  concurrent-duplicate window.
- **Monitoring and alarms**: CloudWatch alarms for DLQ depth, Lambda errors/throttles,
  SQS age, breaker state changes, `spilled`/`failed`/`invalid` counters, disk buffer file
  count, and SiteWise `BatchPutAssetPropertyValue` failures.
- **Retention and cost**: tune `archive_retention_days`, `log_retention_days`, DLQ
  retention, DynamoDB on-demand throughput, S3 requests, and SiteWise ingestion/storage
  costs; note the 24-hour dedupe TTL bounds replay safety.
- **Throttling / limits**: SiteWise batch entry limits and per-account throttling, SQS
  batch size 10, Lambda concurrency and timeout, payload cap of 256 points, disk cap of
  100,000 files. Set alarms before raising any limit.
- **Multi-AZ and DR**: managed services are regional; define a regional failover plan,
  backup/restore for the archive and state, and test replay from S3 into SiteWise.
- **IaC state**: replace local Terraform state with a locked remote backend and separate
  dev/staging/prod state.
- **Load testing and runbooks**: characterize p95/p99 latency and throughput, run a
  sustained outage drill against a staging account, and publish the failure drills in
  section 10 as operator runbooks.
- **Consistency cleanup**: `SITEWISE_SINK_MODE` in `src/config.ts:12-15` uses `fake|aws`,
  while `terraform/lambda.tf:45` passes `batch_put_asset_property_value|disabled`; unify
  these conventions when the real handler is added. Also decide whether `cycle_count`
  should be added to the SiteWise measurement map (`terraform/locals.tf:17-25`).

Trade-offs to keep in mind: disk buffering increases durability but adds recovery logic and
disk space risk; batching raises throughput but adds up to `flushIntervalMs` of delay;
larger `maxPending` reduces spills but risks losing more in a hard crash; a longer dedupe
TTL prevents stale replays but costs more DynamoDB storage; a lower breaker threshold fails
fast but can trip on a brief blip.

## 13. Troubleshooting table

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| `Invalid telemetry payload: ...points.0.property` | Property name violates regex or payload shape mismatch | Fix producer; check `bess.telemetry.v1`, integer `timestampMs`, 1-256 points |
| `Payload timestamp is Xs in the future` | Device clock advanced more than 5 min | Fix NTP; do not relax `MAX_CLOCK_SKEW_MS` without a reason |
| `Payload is Xh old` | Message older than 24 h | Check store-and-forward device backlog and clocks |
| Points silently missing, `received` low | Individual `ts` out of bounds, skipped by `normalizeTelemetry` | Wire `onInvalidPoint` in the writer to log skips |
| All values `quality: BAD` for one property | Value outside `PLAUSIBLE_RANGES` | Verify sensor units or add a correct range |
| `stats.duplicates` unexpectedly high | Producer reusing sequence numbers across restarts | Persist per-device sequence on the device |
| `Disk buffer is full (100000 files)` | Sink outage longer than buffer capacity | Restore sink, drain with `writer.stop()`, raise `maxFiles`, alert sooner |
| `Circuit breaker is OPEN; retry in ...` | 5 consecutive failures in 5 s window | Check sink health; wait for cooldown; watch state-change logs |
| `batch exhausted retries; moved to DLQ` | Sink failed all 5 attempts | Inspect DLQ messages (`reason` + `point`), fix root cause, replay |
| `partial SiteWise batch; requeued rejected points` | Per-entry rejection, often throttling | Check SiteWise throttling and batch size |
| `MQTT ECONNREFUSED 127.0.0.1:1883` | No broker running | Start Mosquitto / check `MQTT_URL` |
| MQTT TLS handshake / auth errors | Wrong CA, cert, or policy; `rejectUnauthorized` | Use real certs, verify thing policy and `iot:Connect` client ARN |
| Local plan fails on IoT endpoint lookup | Free LocalStack has no IoT data endpoint | `enable_iot = false`, or provide a paid token |
| `LocalStack does not support IoT SiteWise...` | `use_localstack` and `enable_sitewise` both true | Set `enable_sitewise = false` locally; use `FakeSiteWiseSink` |
| `verify:terraform` prints `SKIP` | No `terraform` on PATH | Install Terraform >= 1.5; the script exits 0 by design |
| Docker cannot mount `./init-hooks` | Directory absent in checkout | `mkdir -p init-hooks` before `docker compose up` |
| Deployed Lambda returns success but writes nothing | No `index.handler` entry point in this checkout | Add an SQS handler that drives `TelemetryWriter` |
| Ingest shutdown appears to hang | `stop()` drains up to 1000 times with a dead sink | Fix sink connectivity or add a shutdown deadline |

## 14. Glossary

| Term | Meaning |
| --- | --- |
| BESS | Battery Energy Storage System |
| SCADA | Supervisory Control And Data Acquisition |
| Telemetry | Time-stamped measurements streamed from devices |
| SoC / SoH | State of Charge / State of Health, both percent |
| MQTT QoS 1 | At-least-once delivery; duplicates are possible, hence dedupe |
| Thing / policy / certificate | IoT Core device identity, permissions, and X.509 credential |
| ATS endpoint | AWS IoT Device Data endpoint with Amazon Trust Services certificates |
| IoT Rule | Managed SQL rule that routes matching MQTT messages to AWS services |
| Asset model / asset / hierarchy | SiteWise schema, instance, and parent-child relationship |
| Property alias | Writable path to a SiteWise asset property |
| SQS visibility timeout | Time a consumed message is hidden before it can be retried |
| DLQ | Dead-letter queue for messages or batches that cannot be processed |
| DynamoDB TTL | Automatic deletion of items whose expiry attribute has passed |
| Idempotency / dedupe key | Applying the same input twice produces one effect; here `assetId:propertyId:sequence` |
| Backpressure | Slowing or shedding input when a downstream queue is full |
| Store-and-forward | Persist locally during an outage, then replay after recovery |
| Exponential backoff with jitter | Retry delays grow geometrically with randomization to avoid synchronized storms |
| Circuit breaker | Fail-fast wrapper that blocks calls to a failing dependency during cooldown |
| SLO / error budget | Availability target over a window and the allowed failure allowance |
| IAM least privilege | Grant only the actions and resources a principal actually needs |
| CloudWatch | AWS logging and metrics service |
| awscc | Terraform provider backed by AWS Cloud Control; required here for SiteWise |
| LocalStack | Local emulator for a subset of AWS APIs; no SiteWise support, paid tiers for IoT |
| IaC | Infrastructure as Code, here Terraform HCL |
