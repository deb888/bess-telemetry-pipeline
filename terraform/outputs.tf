output "region" {
  description = "AWS region where the pipeline is deployed."
  value       = var.aws_region
}

output "archive_bucket" {
  description = "S3 bucket holding raw telemetry payloads."
  value       = aws_s3_bucket.archive.id
}

output "queue_url" {
  description = "URL of the main ingest queue."
  value       = aws_sqs_queue.ingest.url
}

output "dlq_url" {
  description = "URL of the ingest dead-letter queue."
  value       = aws_sqs_queue.dlq.url
}

output "table_name" {
  description = "DynamoDB idempotency table used by the writer Lambda."
  value       = aws_dynamodb_table.idempotency.name
}

output "lambda_function_name" {
  description = "Name of the telemetry ingestion Lambda."
  value       = aws_lambda_function.ingest.function_name
}

output "iot_endpoint" {
  description = "AWS IoT Core data-ATS endpoint, or the LocalStack IoT URL when running locally."
  value       = try(data.aws_iot_endpoint.ats[0].endpoint_address, lookup(var.localstack_endpoints, "iot", null))
}

output "sitewise_model_id" {
  description = "ID of the SiteWise plant asset model when SiteWise is enabled."
  value       = try(awscc_iotsitewise_asset_model.plant[0].asset_model_id, null)
}
