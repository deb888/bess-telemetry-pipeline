locals {
  dist_dir       = "${path.module}/../dist"
  dist_available = length(try(fileset(local.dist_dir, "*"), [])) > 0

  lambda_zip  = local.dist_available ? data.archive_file.from_dist[0].output_path : data.archive_file.placeholder[0].output_path
  lambda_hash = local.dist_available ? data.archive_file.from_dist[0].output_base64sha256 : data.archive_file.placeholder[0].output_base64sha256
}

data "archive_file" "from_dist" {
  count = local.dist_available ? 1 : 0

  type        = "zip"
  source_dir  = local.dist_dir
  output_path = "${path.module}/.terraform/ingest-from-dist.zip"
}

# Lets `terraform plan` work before the TypeScript bundle has been built.
data "archive_file" "placeholder" {
  count = local.dist_available ? 0 : 1

  type                    = "zip"
  source_content          = "exports.handler = async () => ({ statusCode: 200, batchItemFailures: [] });\n"
  source_content_filename = "index.js"
  output_path             = "${path.module}/.terraform/ingest-placeholder.zip"
}

resource "aws_cloudwatch_log_group" "ingest" {
  name              = "/aws/lambda/${local.name_prefix}-ingest"
  retention_in_days = var.log_retention_days
}

resource "aws_lambda_function" "ingest" {
  function_name = "${local.name_prefix}-ingest"
  role          = aws_iam_role.lambda.arn

  filename         = local.lambda_zip
  source_code_hash = local.lambda_hash
  handler          = var.lambda_handler
  runtime          = var.lambda_runtime
  memory_size      = var.lambda_memory_size
  timeout          = var.lambda_timeout

  environment {
    variables = {
      SITEWISE_SINK_MODE = local.sitewise_enabled ? "batch_put_asset_property_value" : "disabled"
      IDEMPOTENCY_TABLE  = aws_dynamodb_table.idempotency.name
      ARCHIVE_BUCKET     = aws_s3_bucket.archive.id
      DLQ_URL            = aws_sqs_queue.dlq.url
    }
  }

  depends_on = [aws_cloudwatch_log_group.ingest]
}

resource "aws_lambda_event_source_mapping" "ingest" {
  event_source_arn = aws_sqs_queue.ingest.arn
  function_name    = aws_lambda_function.ingest.arn
  batch_size       = 10
  enabled          = true
}
