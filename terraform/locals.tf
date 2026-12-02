locals {
  name_prefix = lower("${var.project}-${var.environment}")

  tags = {
    Project     = var.project
    Environment = var.environment
    ManagedBy   = "terraform"
  }

  telemetry_topic_filter = "bess/+/telemetry"
  telemetry_topic        = "bess/${var.project}/telemetry"

  sitewise_enabled = var.enable_sitewise && !var.use_localstack

  # Measurement definitions shared by the SiteWise asset model and the assets.
  # Keys become logical IDs so property names stay stable across plan/apply.
  measurements = {
    soc             = { name = "State of Charge", unit = "%" }
    soh             = { name = "State of Health", unit = "%" }
    voltage         = { name = "Voltage", unit = "V" }
    current         = { name = "Current", unit = "A" }
    temperature_c   = { name = "Temperature", unit = "Cel" }
    active_power_mw = { name = "Active Power", unit = "MW" }
    frequency_hz    = { name = "Frequency", unit = "Hz" }
  }
}

check "sitewise_not_supported_on_localstack" {
  assert {
    condition     = !var.use_localstack || !var.enable_sitewise
    error_message = "LocalStack does not support IoT SiteWise; set enable_sitewise = false for local use."
  }
}
