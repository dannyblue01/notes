import * as cdk from 'aws-cdk-lib';
import { Construct } from 'constructs';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';

/**
 * Single-table design (schema documented in secure-notes-app-plan.md §1):
 *   PK=NOTE#<noteId> SK=META             — the note itself, incl. ownerId
 *   PK=NOTE#<noteId> SK=SHARE#<userId>   — a grant (Phase 3)
 *   GSI1: USER#<userId> → NOTE#<noteId>  — "my notes" / "shared with me"
 */
export class DataStack extends cdk.Stack {
  readonly notesTable: dynamodb.Table;

  constructor(scope: Construct, id: string, props?: cdk.StackProps) {
    super(scope, id, props);

    this.notesTable = new dynamodb.Table(this, 'NotesTable', {
      partitionKey: { name: 'PK', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'SK', type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      // Encryption at rest with an AWS-managed KMS key. A customer-managed
      // key adds cost/complexity without demo value at this scale.
      encryption: dynamodb.TableEncryption.AWS_MANAGED,
      pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
      // Learning project: allow clean teardown. Production would RETAIN.
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    this.notesTable.addGlobalSecondaryIndex({
      indexName: 'GSI1',
      partitionKey: { name: 'GSI1PK', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'GSI1SK', type: dynamodb.AttributeType.STRING },
      projectionType: dynamodb.ProjectionType.ALL,
    });

    new cdk.CfnOutput(this, 'NotesTableName', { value: this.notesTable.tableName });
  }
}
