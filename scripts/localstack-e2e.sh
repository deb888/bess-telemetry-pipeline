#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$root"

fail() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }

command -v docker >/dev/null 2>&1 || fail 'docker is required for the LocalStack smoke test'
command -v terraform >/dev/null 2>&1 || fail 'terraform is required for the LocalStack smoke test'

tfvars="$root/terraform/locals.tfvars.local"
if [ ! -f "$tfvars" ]; then
  cp "$root/terraform/locals.tfvars.local.example" "$tfvars"
  printf 'Created %s from the example; review it before running against real AWS.\n' "$tfvars"
fi

printf '==> Starting LocalStack\n'
docker compose -f docker-compose.localstack.yml up -d

printf '==> Waiting for LocalStack health\n'
for _ in $(seq 1 60); do
  if curl -fsS http://localhost:4566/_localstack/health >/dev/null 2>&1; then
    break
  fi
  sleep 2
done
curl -fsS http://localhost:4566/_localstack/health >/dev/null || fail 'LocalStack did not become healthy'

printf '==> Terraform init\n'
terraform -chdir="$root/terraform" init -backend=false

printf '==> Terraform apply (LocalStack, SiteWise disabled)\n'
terraform -chdir="$root/terraform" apply -auto-approve -var-file="$tfvars"

printf '==> Verify resources\n'
if command -v aws >/dev/null 2>&1; then
  export AWS_ACCESS_KEY_ID=test AWS_SECRET_ACCESS_KEY=test AWS_DEFAULT_REGION=us-east-1
  aws --endpoint-url=http://localhost:4566 s3 ls
  aws --endpoint-url=http://localhost:4566 sqs list-queues
  aws --endpoint-url=http://localhost:4566 dynamodb list-tables
  aws --endpoint-url=http://localhost:4566 lambda list-functions
else
  printf 'SKIP: aws CLI not installed; terraform apply succeeded but resource listing was skipped.\n'
fi

printf '==> Application end-to-end tests\n'
npm run e2e:local

printf '==> Terraform destroy\n'
terraform -chdir="$root/terraform" destroy -auto-approve -var-file="$tfvars"
docker compose -f docker-compose.localstack.yml down

printf 'LocalStack smoke test complete.\n'
