# Terraform infrastructure

AWS IoT Core MQTT telemetry (`bess/{plantId}/telemetry`) is archived to S3, queued in SQS,
written by a Lambda with DynamoDB idempotency, and optionally normalized into AWS IoT SiteWise.

## Layout

- `versions.tf` — Terraform >= 1.5, providers `aws ~> 5.0`, `archive ~> 2.4`, `random ~> 3.5`, `awscc ~> 1.0`.
- `provider.tf` — AWS provider, LocalStack endpoint override, account/partition/IoT endpoint data sources.
- `s3.tf`, `sqs.tf`, `dynamodb.tf`, `iam.tf`, `iot.tf`, `lambda.tf`, `sitewise.tf`, `outputs.tf`.
- `terraform.tfvars.example` and `locals.tfvars.local.example` — copy and edit; neither contains secrets.

The `awscc` provider is required for SiteWise: `hashicorp/aws` has **no** `aws_iot_sitewise_*`
resources. The supported resources are `awscc_iotsitewise_asset_model` / `awscc_iotsitewise_asset`.
They use attribute lists, so the plant -> rack -> module hierarchy and measurement properties are
built with `for` expressions rather than dynamic blocks.

## Real AWS

```bash
cd terraform
cp terraform.tfvars.example terraform.tfvars
# Set real values in terraform.tfvars; credentials come from the usual AWS
# environment variables / profiles, never from this repository.
terraform init
terraform fmt -check -recursive .
terraform validate
terraform plan -out=tfplan
terraform apply tfplan
```

Set `enable_sitewise = true` to create the asset model and the three example assets. This needs
credentials allowed to call `iotsitewise:*` writes and the `awscc` provider.

To provision a device certificate, create a private key and CSR outside Terraform, then pass the
CSR as a sensitive variable (for example `-var-file=device-csr.tfvars`). The private key never
enters state: Terraform only registers the signed certificate.

## LocalStack

```bash
# From the repo root
docker compose -f docker-compose.localstack.yml up -d

cd terraform
cp locals.tfvars.local.example locals.tfvars.local
terraform init
terraform plan -var-file=locals.tfvars.local
terraform apply -var-file=locals.tfvars.local
```

`use_localstack = true` routes S3, SQS, DynamoDB, Lambda, IAM, STS, CloudFormation, CloudWatch and
IoT to `http://localhost:4566`, enables path-style S3, and skips credential/metadata checks using
the standard LocalStack dummy credentials (`test`).

### LocalStack limitations

- **IoT SiteWise is not implemented by LocalStack at all.** Keep `enable_sitewise = false`. A
  Terraform check aborts the plan if both `use_localstack` and `enable_sitewise` are true.
- **AWS IoT Core requires a paid LocalStack Base plan**, and the IoT *data* endpoint requires
  Ultimate. Without `LOCALSTACK_AUTH_TOKEN`, keep `enable_iot = false` (as in the example
  tfvars), which skips things, policies, certificates, and the IoT topic rule. The
  `aws_iot_endpoint` data source is also skipped locally.
- Even with a token, parts of IAM/S3/Lambda emulation differ from AWS; treat local applies as
  smoke tests, not proof of a production deployment.
- `data.archive_file` zips `../dist` when it exists, otherwise it packages a harmless inline
  placeholder Lambda so planning works before the TypeScript build.

## Verification

```bash
bash scripts/verify-terraform.sh
```

If Terraform is not installed the script prints a clear SKIP message and exits 0; otherwise it runs
`fmt -check`, `init -backend=false`, and `validate`.
