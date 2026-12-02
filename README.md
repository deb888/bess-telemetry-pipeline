# bess-telemetry-pipeline

A teaching-grade, AWS-ready **BESS / SCADA telemetry ingestion pipeline** written in TypeScript.

Device telemetry (state of charge, voltage, temperature, power, frequency…) is published over MQTT to **AWS IoT Core**, archived to S3, queued through SQS, deduplicated, and written into **AWS IoT SiteWise**. Infrastructure is defined in **Terraform**, and a **LocalStack** harness exercises the stack locally.

> **Reliability note:** no system can guarantee 100% uptime or zero delay. This repo targets high availability with durable buffering, idempotent writes, retries with jitter, circuit breaking, backpressure, and a dead-letter queue. Read [LEARNING.md](LEARNING.md) for the honest limits and the full design.

## Start here

- **[LEARNING.md](LEARNING.md)** — the full learning manual: domain primer, architecture, data contract, every reliability mechanism, AWS services, Terraform, LocalStack limitations, runbook, failure drills, testing, production checklist, and glossary.
- **[terraform/README.md](terraform/README.md)** — infrastructure specifics.

## Architecture

```
BESS plant / simulator
        | MQTT  bess/{plantId}/telemetry
        v
AWS IoT Core  --IoT Rule-->  S3 (raw archive)
        |                    SQS (ingest queue)
        v                    v
   TLS certs/policy      Writer (this repo)
                            |  zod validation + range quality
                            |  idempotency (DynamoDB TTL)
                            |  batching, retry + jitter, circuit breaker
                            |  spill-to-disk buffer, DLQ
                            v
                       AWS IoT SiteWise
                     (plant -> rack -> module)
```

## Quick start (no AWS account, no Docker)

```bash
npm install
npm run typecheck      # strict TypeScript
npm test               # 25 unit + end-to-end tests
npm run e2e:local      # standalone outage/dedupe demonstration
npm run build          # compile to dist/
```

The local end-to-end tests exercise the complete application pipeline with a `FakeSiteWiseSink`, including a full sink outage and replay from the on-disk buffer.

## Run with a real MQTT broker

```bash
# terminal 1
MQTT_URL=mqtt://localhost:1883 npm run simulate

# terminal 2
MQTT_URL=mqtt://localhost:1883 SITEWISE_SINK_MODE=fake npm run ingest
```

For real AWS, set `SITEWISE_SINK_MODE=aws` and `AWS_REGION`, and configure credentials through the standard AWS environment variables or profile. Device certificates and policies are provisioned by Terraform.

## Terraform

```bash
cd terraform
cp terraform.tfvars.example terraform.tfvars
terraform init
terraform plan
terraform apply
```

Important: SiteWise resources use the `awscc` provider and are gated by `enable_sitewise = true`. LocalStack does **not** emulate SiteWise, and AWS IoT on LocalStack requires a paid Base plan. See [terraform/README.md](terraform/README.md).

## LocalStack smoke test

Requires Docker, Terraform, the AWS CLI, and (for IoT resources) a LocalStack Base license token.

```bash
bash scripts/localstack-e2e.sh
bash scripts/verify-terraform.sh
```

## Verification status

Verified on the development machine: `npm install`, `npm run typecheck`, `npm test` (25/25), `npm run build`, `npm run e2e:local`, and Terraform `fmt`/`init`/`validate` (with a temporary Terraform binary).

Not performed here: any AWS deployment, any live LocalStack run, and any load test. Docker, Terraform, and the AWS CLI are not installed on this machine.

## Layout

| Path | Purpose |
| --- | --- |
| `src/domain/telemetry.ts` | Payload schema, validation, quality assessment |
| `src/reliability/` | Retry, circuit breaker, idempotency |
| `src/buffering/disk-buffer.ts` | Durable store-and-forward queue |
| `src/ingest/` | SiteWise sinks, writer, DynamoDB dedupe store, SQS DLQ |
| `src/publisher/` | BESS simulator and MQTT publisher |
| `src/mqtt/` | MQTT subscriber |
| `src/pipeline.ts` | Wiring for the complete pipeline |
| `terraform/` | AWS-ready infrastructure |
| `test/` | Unit and end-to-end tests |
| `LEARNING.md` | Full learning manual |
