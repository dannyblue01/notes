import * as path from 'node:path';
import * as cdk from 'aws-cdk-lib';
import { Construct } from 'constructs';
import * as cloudfront from 'aws-cdk-lib/aws-cloudfront';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as s3deploy from 'aws-cdk-lib/aws-s3-deployment';

export interface FrontendDeployStackProps extends cdk.StackProps {
  siteBucket: s3.IBucket;
  distribution: cloudfront.IDistribution;
  /** Runtime configuration served to the SPA as /config.json. */
  config: Record<string, string>;
}

/**
 * Publishes the built SPA (frontend/dist) plus a generated config.json with
 * the deploy-time values (pool id, client id, API URL). Keeping config out of
 * the JS bundle means the frontend build is environment-agnostic — and none
 * of these values are secrets, they're the same ones visible in the browser.
 */
export class FrontendDeployStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: FrontendDeployStackProps) {
    super(scope, id, props);

    new s3deploy.BucketDeployment(this, 'DeploySite', {
      destinationBucket: props.siteBucket,
      sources: [
        // config.json is excluded from the asset (it's the gitignored local
        // dev copy) — the cloud always gets the generated one below.
        s3deploy.Source.asset(path.join(__dirname, '../../frontend/dist'), {
          exclude: ['config.json'],
        }),
        s3deploy.Source.jsonData('config.json', props.config),
      ],
      distribution: props.distribution,
      distributionPaths: ['/*'],
    });
  }
}
