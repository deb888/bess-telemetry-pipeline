resource "aws_dynamodb_table" "idempotency" {
  name         = "${local.name_prefix}-telemetry-dedupe"
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "dedupe_key"

  attribute {
    name = "dedupe_key"
    type = "S"
  }

  # Only key attributes are declared here; adding expires_at as an attribute
  # would make Terraform detect a permanent drift on the table schema.
  ttl {
    attribute_name = "expires_at"
    enabled        = true
  }
}
