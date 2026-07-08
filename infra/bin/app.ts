#!/usr/bin/env node
import * as cdk from 'aws-cdk-lib';
import { FoundationStack } from '../lib/foundation-stack';
import { ApiStack } from '../lib/api-stack';

const app = new cdk.App();

// Single region for the whole app in v1. us-east-1 specifically because
// AWS::Budgets resources can only be created there, and cross-region stack
// wiring is complexity we don't need yet.
const env = {
  account: process.env.CDK_DEFAULT_ACCOUNT,
  region: 'us-east-1',
};

new FoundationStack(app, 'SecureNotes-Foundation', { env });
new ApiStack(app, 'SecureNotes-Api', { env });
