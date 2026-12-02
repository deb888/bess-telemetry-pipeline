resource "aws_iot_thing_type" "device" {
  count = var.enable_iot ? 1 : 0

  name = "${local.name_prefix}-device"

  properties {
    description = "BESS telemetry device type"
  }
}

resource "aws_iot_thing" "device" {
  count = var.enable_iot ? 1 : 0

  name            = "${local.name_prefix}-device-01"
  thing_type_name = aws_iot_thing_type.device[0].name
  attributes = {
    project     = var.project
    environment = var.environment
  }
}

data "aws_iam_policy_document" "device_policy" {
  statement {
    effect    = "Allow"
    actions   = ["iot:Connect"]
    resources = ["${local.arn_prefix}:iot:${var.aws_region}:${data.aws_caller_identity.current.account_id}:client/${var.project}-*"]
  }

  statement {
    effect    = "Allow"
    actions   = ["iot:Publish"]
    resources = ["${local.arn_prefix}:iot:${var.aws_region}:${data.aws_caller_identity.current.account_id}:topic/${local.telemetry_topic}"]
  }
}

resource "aws_iot_policy" "device" {
  count = var.enable_iot ? 1 : 0

  name   = "${local.name_prefix}-device-policy"
  policy = data.aws_iam_policy_document.device_policy.json
}

# The CSR is supplied by the device: AWS signs it and returns only a public
# certificate. The matching private key never enters Terraform state.
resource "aws_iot_certificate" "device" {
  count = var.enable_iot && var.device_certificate_csr != null ? 1 : 0

  csr    = var.device_certificate_csr
  active = true
}

resource "aws_iot_policy_attachment" "device" {
  count = length(aws_iot_certificate.device) > 0 ? 1 : 0

  policy = aws_iot_policy.device[0].name
  target = aws_iot_certificate.device[0].arn
}

resource "aws_iot_thing_principal_attachment" "device" {
  count = length(aws_iot_certificate.device) > 0 ? 1 : 0

  thing     = aws_iot_thing.device[0].name
  principal = aws_iot_certificate.device[0].arn
}

# s3:PutObject and sqs:SendMessage are granted to this role in iam.tf. The
# lambda action is authorized by aws_lambda_permission (IoT invokes Lambda
# directly, without an IAM role on the rule side).
resource "aws_iot_topic_rule" "ingest" {
  count = var.enable_iot ? 1 : 0

  name        = "bess_telemetry_rule"
  description = "Archive and enqueue raw BESS telemetry messages"
  enabled     = true
  sql         = "SELECT * FROM '${local.telemetry_topic_filter}'"
  sql_version = "2016-03-23"

  s3 {
    bucket_name = aws_s3_bucket.archive.id
    key         = "raw/!{timestamp:yyyy}/!{timestamp:MM}/!{timestamp:dd}/!{newuuid()}.json"
    role_arn    = aws_iam_role.iot_rule[0].arn
  }

  sqs {
    queue_url  = aws_sqs_queue.ingest.id
    role_arn   = aws_iam_role.iot_rule[0].arn
    use_base64 = true
  }

  lambda {
    function_arn = aws_lambda_function.ingest.arn
  }
}

resource "aws_lambda_permission" "iot_invoke" {
  count = var.enable_iot ? 1 : 0

  statement_id  = "AllowIoTRuleInvoke"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.ingest.function_name
  principal     = "iot.amazonaws.com"
  source_arn    = aws_iot_topic_rule.ingest[0].arn
}
