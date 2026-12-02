terraform {
  required_version = ">= 1.5"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 5.0"
    }

    archive = {
      source  = "hashicorp/archive"
      version = "~> 2.4"
    }

    random = {
      source  = "hashicorp/random"
      version = "~> 3.5"
    }

    # IoT SiteWise has no resources in hashicorp/aws. The Cloud Control (awscc)
    # provider is the supported way to manage SiteWise asset models and assets.
    awscc = {
      source  = "hashicorp/awscc"
      version = "~> 1.0"
    }
  }
}
