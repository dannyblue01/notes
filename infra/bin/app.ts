#!/usr/bin/env node
import * as cdk from 'aws-cdk-lib';
import { ApiStack } from '../lib/api-stack';
import { AuthStack } from '../lib/auth-stack';
import { DataStack } from '../lib/data-stack';
import { FoundationStack } from '../lib/foundation-stack';
import { FrontendDeployStack } from '../lib/frontend-deploy-stack';
import { HostingStack } from '../lib/hosting-stack';

const app = new cdk.App();

// Single region for the whole app in v1. us-east-1 specifically because
// AWS::Budgets resources can only be created there, and cross-region stack
// wiring is complexity we don't need yet.
const env = {
  account: process.env.CDK_DEFAULT_ACCOUNT,
  region: 'us-east-1',
};

// New AWS accounts cannot create CloudFront distributions until AWS Support
// verifies the account. Until then, deploy with `-c cdn=off`: the auth and
// API stacks still go up and the SPA runs against them from localhost.
const cdnEnabled = app.node.tryGetContext('cdn') !== 'off';

new FoundationStack(app, 'SecureNotes-Foundation', { env });

const hosting = cdnEnabled ? new HostingStack(app, 'SecureNotes-Hosting', { env }) : undefined;

const auth = new AuthStack(app, 'SecureNotes-Auth', {
  env,
  siteOrigin: hosting?.siteOrigin,
});

const data = new DataStack(app, 'SecureNotes-Data', { env });

const api = new ApiStack(app, 'SecureNotes-Api', {
  env,
  userPool: auth.userPool,
  notesTable: data.notesTable,
  auditTable: data.auditTable,
  siteOrigin: hosting?.siteOrigin,
});

if (hosting) {
  new FrontendDeployStack(app, 'SecureNotes-FrontendDeploy', {
    env,
    siteBucket: hosting.siteBucket,
    distribution: hosting.distribution,
    config: {
      authority: `https://cognito-idp.${env.region}.amazonaws.com/${auth.userPool.userPoolId}`,
      clientId: auth.userPoolClient.userPoolClientId,
      cognitoDomain: auth.cognitoDomainUrl,
      apiUrl: api.apiUrl,
    },
  });
}
