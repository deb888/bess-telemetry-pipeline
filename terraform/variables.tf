variable "project" {
  description = "Short project name used as the resource name prefix."
  type        = string
  default     = "bess"
}

variable "environment" {
  description = "Deployment environment, e.g. dev, staging, prod."
  type        = string
  default     = "dev"
}

variable "aws_region" {
  description = "AWS region for all resources."
  type        = string
  default     = "us-east-1"
}

variable "use_localstack" {
  description = "Point the AWS provider at LocalStack endpoints."
  type        = bool
  default     = false
}

variable "localstack_endpoints" {
  description = "Map of AWS service names to LocalStack URLs, e.g. { s3 = \"http://localhost:4566\" }."
  type        = map(string)
  default     = {}
}

variable "enable_sitewise" {
  description = "Create IoT SiteWise models and assets. Must remain false on LocalStack."
  type        = bool
  default     = false
}

variable "enable_iot" {
  description = "Create AWS IoT Core resources. LocalStack needs a paid plan for these."
  type        = bool
  default     = true
}

variable "archive_retention_days" {
  description = "Days before raw telemetry objects (and old versions) expire in S3."
  type        = number
  default     = 90
}

variable "lambda_memory_size" {
  description = "Memory allocated to the ingestion Lambda, in MB."
  type        = number
  default     = 512
}

variable "lambda_timeout" {
  description = "Lambda timeout in seconds. The SQS visibility timeout is 3x this value."
  type        = number
  default     = 60
}

variable "log_retention_days" {
  description = "CloudWatch log retention for the ingestion Lambda, in days."
  type        = number
  default     = 14
}

variable "lambda_runtime" {
  description = "Lambda runtime for the compiled TypeScript bundle."
  type        = string
  default     = "nodejs20.x"
}

variable "lambda_handler" {
  description = "Lambda handler exported by the bundle in ../dist."
  type        = string
  default     = "index.handler"
}

variable "device_certificate_csr" {
  description = "PEM-encoded CSR for an optional device certificate. Keep this out of version control."
  type        = string
  default     = null
  sensitive   = true
}
