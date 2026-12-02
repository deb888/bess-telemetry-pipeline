provider "aws" {
  region = var.aws_region

  # Static, well-known dummy values used only for LocalStack. They are not
  # credentials for any real AWS account.
  access_key = var.use_localstack ? "test" : null
  secret_key = var.use_localstack ? "test" : null

  skip_credentials_validation = var.use_localstack
  skip_metadata_api_check     = var.use_localstack
  skip_region_validation      = var.use_localstack
  skip_requesting_account_id  = var.use_localstack
  s3_use_path_style           = var.use_localstack

  dynamic "endpoints" {
    for_each = var.use_localstack ? [1] : []

    content {
      cloudformation = lookup(var.localstack_endpoints, "cloudformation", null)
      cloudwatch     = lookup(var.localstack_endpoints, "cloudwatch", null)
      dynamodb       = lookup(var.localstack_endpoints, "dynamodb", null)
      iam            = lookup(var.localstack_endpoints, "iam", null)
      iot            = lookup(var.localstack_endpoints, "iot", null)
      lambda         = lookup(var.localstack_endpoints, "lambda", null)
      logs           = lookup(var.localstack_endpoints, "logs", null)
      s3             = lookup(var.localstack_endpoints, "s3", null)
      sqs            = lookup(var.localstack_endpoints, "sqs", null)
      sts            = lookup(var.localstack_endpoints, "sts", null)
    }
  }

  default_tags {
    tags = local.tags
  }
}

# Only used when enable_sitewise = true; that path requires real AWS. The
# dummy values keep a local plan from probing IMDS when no resources apply.
provider "awscc" {
  region                  = var.aws_region
  access_key              = var.use_localstack ? "test" : null
  secret_key              = var.use_localstack ? "test" : null
  skip_metadata_api_check = var.use_localstack

  endpoints = var.use_localstack ? { sts = lookup(var.localstack_endpoints, "sts", null) } : null
}

data "aws_caller_identity" "current" {}

data "aws_partition" "current" {}

# Gate the IoT control-plane lookup: the free LocalStack image has no IoT data
# endpoint, and querying it would make local plans fail.
data "aws_iot_endpoint" "ats" {
  count = var.enable_iot && !var.use_localstack ? 1 : 0

  endpoint_type = "iot:Data-ATS"
}
