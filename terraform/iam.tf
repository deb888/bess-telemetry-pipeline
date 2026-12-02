locals {
  arn_prefix = "arn:${data.aws_partition.current.partition}"
}

data "aws_iam_policy_document" "iot_rule_assume" {
  statement {
    effect  = "Allow"
    actions = ["sts:AssumeRole"]

    principals {
      type        = "Service"
      identifiers = ["iot.amazonaws.com"]
    }
  }
}

data "aws_iam_policy_document" "lambda_assume" {
  statement {
    effect  = "Allow"
    actions = ["sts:AssumeRole"]

    principals {
      type        = "Service"
      identifiers = ["lambda.amazonaws.com"]
    }
  }
}

data "aws_iam_policy_document" "iot_rule" {
  statement {
    effect    = "Allow"
    actions   = ["s3:PutObject"]
    resources = ["${aws_s3_bucket.archive.arn}/*"]
  }

  statement {
    effect    = "Allow"
    actions   = ["sqs:SendMessage"]
    resources = [aws_sqs_queue.ingest.arn]
  }
}

data "aws_iam_policy_document" "lambda" {
  statement {
    effect = "Allow"

    actions = [
      "sqs:ReceiveMessage",
      "sqs:DeleteMessage",
      "sqs:GetQueueAttributes",
    ]

    resources = [aws_sqs_queue.ingest.arn]
  }

  statement {
    effect    = "Allow"
    actions   = ["sqs:SendMessage"]
    resources = [aws_sqs_queue.dlq.arn]
  }

  statement {
    effect = "Allow"

    actions = [
      "dynamodb:GetItem",
      "dynamodb:PutItem",
    ]

    resources = [aws_dynamodb_table.idempotency.arn]
  }

  statement {
    effect    = "Allow"
    actions   = ["s3:PutObject"]
    resources = ["${aws_s3_bucket.archive.arn}/*"]
  }
}

resource "aws_iam_role" "iot_rule" {
  count = var.enable_iot ? 1 : 0

  name               = "${local.name_prefix}-iot-rule-role"
  assume_role_policy = data.aws_iam_policy_document.iot_rule_assume.json
}

resource "aws_iam_role_policy" "iot_rule" {
  count = var.enable_iot ? 1 : 0

  name   = "archive-and-enqueue"
  role   = aws_iam_role.iot_rule[0].id
  policy = data.aws_iam_policy_document.iot_rule.json
}

resource "aws_iam_role" "lambda" {
  name               = "${local.name_prefix}-ingest-lambda-role"
  assume_role_policy = data.aws_iam_policy_document.lambda_assume.json
}

resource "aws_iam_role_policy_attachment" "lambda_basic" {
  role       = aws_iam_role.lambda.name
  policy_arn = "${local.arn_prefix}:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"
}

resource "aws_iam_role_policy" "lambda" {
  name   = "ingest-access"
  role   = aws_iam_role.lambda.id
  policy = data.aws_iam_policy_document.lambda.json
}

# SiteWise write access is attached only when the real-AWS SiteWise path is on.
resource "aws_iam_role_policy" "sitewise_iot_rule" {
  count = local.sitewise_enabled && var.enable_iot ? 1 : 0

  name = "sitewise-write"
  role = aws_iam_role.iot_rule[0].id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow"
      Action   = ["iotsitewise:BatchPutAssetPropertyValue"]
      Resource = ["${local.arn_prefix}:iotsitewise:${var.aws_region}:${data.aws_caller_identity.current.account_id}:asset/*"]
    }]
  })
}

resource "aws_iam_role_policy" "sitewise_lambda" {
  count = local.sitewise_enabled ? 1 : 0

  name = "sitewise-write"
  role = aws_iam_role.lambda.id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow"
      Action   = ["iotsitewise:BatchPutAssetPropertyValue"]
      Resource = ["${local.arn_prefix}:iotsitewise:${var.aws_region}:${data.aws_caller_identity.current.account_id}:asset/*"]
    }]
  })
}
