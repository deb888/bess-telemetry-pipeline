# LocalStack does not implement IoT SiteWise at all, so every resource here is
# gated by enable_sitewise (which is false for local use). These resources use
# hashicorp/awscc: hashicorp/aws has no SiteWise asset/asset-model resources.
# The awscc provider models nested items as attribute lists rather than blocks,
# so for-expressions are used instead of dynamic blocks.

resource "awscc_iotsitewise_asset_model" "module" {
  count = local.sitewise_enabled ? 1 : 0

  asset_model_name        = "${local.name_prefix}-module-model"
  asset_model_description = "Battery module measurements"

  asset_model_properties = [
    for key, measurement in local.measurements : {
      logical_id = key
      name       = measurement.name
      data_type  = "DOUBLE"
      unit       = measurement.unit
      type = {
        type_name = "Measurement"
      }
    }
  ]

  tags = [
    for key, value in local.tags : { key = key, value = value }
  ]
}

resource "awscc_iotsitewise_asset_model" "rack" {
  count = local.sitewise_enabled ? 1 : 0

  asset_model_name        = "${local.name_prefix}-rack-model"
  asset_model_description = "Battery rack containing modules"

  asset_model_hierarchies = [
    {
      logical_id           = "Module"
      name                 = "Module"
      child_asset_model_id = awscc_iotsitewise_asset_model.module[0].asset_model_id
    }
  ]

  tags = [
    for key, value in local.tags : { key = key, value = value }
  ]
}

resource "awscc_iotsitewise_asset_model" "plant" {
  count = local.sitewise_enabled ? 1 : 0

  asset_model_name        = "${local.name_prefix}-plant-model"
  asset_model_description = "BESS plant containing racks"

  asset_model_hierarchies = [
    {
      logical_id           = "Rack"
      name                 = "Rack"
      child_asset_model_id = awscc_iotsitewise_asset_model.rack[0].asset_model_id
    }
  ]

  tags = [
    for key, value in local.tags : { key = key, value = value }
  ]
}

resource "awscc_iotsitewise_asset" "plant" {
  count = local.sitewise_enabled ? 1 : 0

  asset_name        = "${local.name_prefix}-plant-01"
  asset_model_id    = awscc_iotsitewise_asset_model.plant[0].asset_model_id
  asset_description = "Example BESS plant"

  tags = [
    for key, value in local.tags : { key = key, value = value }
  ]
}

resource "awscc_iotsitewise_asset" "rack" {
  count = local.sitewise_enabled ? 1 : 0

  asset_name        = "${local.name_prefix}-rack-01"
  asset_model_id    = awscc_iotsitewise_asset_model.rack[0].asset_model_id
  asset_description = "Example rack in plant 01"

  asset_hierarchies = [
    {
      logical_id     = "Rack"
      child_asset_id = awscc_iotsitewise_asset.plant[0].asset_id
    }
  ]

  tags = [
    for key, value in local.tags : { key = key, value = value }
  ]
}

resource "awscc_iotsitewise_asset" "module" {
  count = local.sitewise_enabled ? 1 : 0

  asset_name        = "${local.name_prefix}-module-01"
  asset_model_id    = awscc_iotsitewise_asset_model.module[0].asset_model_id
  asset_description = "Example module in rack 01"

  asset_hierarchies = [
    {
      logical_id     = "Module"
      child_asset_id = awscc_iotsitewise_asset.rack[0].asset_id
    }
  ]

  asset_properties = [
    for key in keys(local.measurements) : {
      logical_id = key
      alias      = "/bess/${var.project}/plant-01/rack-01/module-01/${key}"
    }
  ]

  tags = [
    for key, value in local.tags : { key = key, value = value }
  ]
}
