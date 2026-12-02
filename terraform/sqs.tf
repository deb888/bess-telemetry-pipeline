resource "aws_sqs_queue" "ingest" {
  name                       = "${local.name_prefix}-telemetry-ingest"
  visibility_timeout_seconds = var.lambda_timeout * 3

  redrive_policy = jsonencode({
    deadLetterTargetArn = aws_sqs_queue.dlq.arn
    maxReceiveCount     = 5
  })
}

resource "aws_sqs_queue" "dlq" {
  name                       = "${local.name_prefix}-telemetry-ingest-dlq"
  message_retention_seconds  = 1209600
  visibility_timeout_seconds = var.lambda_timeout * 3
}
