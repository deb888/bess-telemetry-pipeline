#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

if ! command -v terraform >/dev/null 2>&1; then
  printf 'SKIP: terraform is not installed on PATH; skipping HCL formatting and validation.\n'
  exit 0
fi

terraform fmt -check -recursive "$root/terraform"
terraform -chdir="$root/terraform" init -backend=false
terraform -chdir="$root/terraform" validate
