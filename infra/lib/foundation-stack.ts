import * as cdk from 'aws-cdk-lib';
import { Construct } from 'constructs';
import * as budgets from 'aws-cdk-lib/aws-budgets';
import * as cloudtrail from 'aws-cdk-lib/aws-cloudtrail';
import * as s3 from 'aws-cdk-lib/aws-s3';

/**
 * Account-level security & cost baseline:
 * - CloudTrail: audit log of every AWS API call (control plane) in the account.
 * - AWS Budget: email alerts before this project costs real money.
 */
export class FoundationStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props?: cdk.StackProps) {
    super(scope, id, props);

    // Deliberately not committed to the repo: pass at deploy time via
    // `-c alertEmail=...` or the ALERT_EMAIL environment variable.
    const alertEmail = this.node.tryGetContext('alertEmail') ?? process.env.ALERT_EMAIL;
    if (!alertEmail) {
      throw new Error(
        'Budget alerts need a recipient: set ALERT_EMAIL or pass -c alertEmail=you@example.com',
      );
    }
    const monthlyBudgetUsd = Number(this.node.tryGetContext('monthlyBudgetUsd') ?? 10);

    const trailBucket = new s3.Bucket(this, 'TrailBucket', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      // Versioning means an overwritten/deleted log file leaves a recoverable
      // trace instead of vanishing.
      versioned: true,
      lifecycleRules: [
        {
          expiration: cdk.Duration.days(90),
          noncurrentVersionExpiration: cdk.Duration.days(30),
        },
      ],
      // Learning project: allow clean teardown with `cdk destroy`. In
      // production, audit logs would be RETAIN + S3 Object Lock so nobody —
      // including an attacker with admin access — can erase their tracks.
      removalPolicy: cdk.RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
    });

    new cloudtrail.Trail(this, 'AccountTrail', {
      bucket: trailBucket,
      isMultiRegionTrail: true,
      includeGlobalServiceEvents: true,
      // File validation lets you prove log files weren't tampered with after delivery.
      enableFileValidation: true,
    });

    new budgets.CfnBudget(this, 'MonthlyBudget', {
      budget: {
        budgetName: 'secure-notes-monthly',
        budgetType: 'COST',
        timeUnit: 'MONTHLY',
        budgetLimit: { amount: monthlyBudgetUsd, unit: 'USD' },
      },
      notificationsWithSubscribers: [
        {
          notification: {
            notificationType: 'ACTUAL',
            comparisonOperator: 'GREATER_THAN',
            threshold: 80,
            thresholdType: 'PERCENTAGE',
          },
          subscribers: [{ subscriptionType: 'EMAIL', address: alertEmail }],
        },
        {
          notification: {
            notificationType: 'FORECASTED',
            comparisonOperator: 'GREATER_THAN',
            threshold: 100,
            thresholdType: 'PERCENTAGE',
          },
          subscribers: [{ subscriptionType: 'EMAIL', address: alertEmail }],
        },
      ],
    });
  }
}
