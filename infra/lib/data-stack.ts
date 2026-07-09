import * as cdk from 'aws-cdk-lib';
import { Construct } from 'constructs';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as ssm from 'aws-cdk-lib/aws-ssm';

/**
 * Single-table design (schema documented in secure-notes-app-plan.md §1):
 *   PK=NOTE#<noteId> SK=META             — the note itself, incl. ownerId
 *   PK=NOTE#<noteId> SK=SHARE#<userId>   — a grant (Phase 3)
 *   GSI1: USER#<userId> → NOTE#<noteId>  — "my notes" / "shared with me"
 *
 * Audit table (Phase 4), append-only by IAM design:
 *   PK=NOTE#<noteId> SK=<ISO timestamp>#<eventId> — actor, action, target.
 *   Handler roles get PutItem only; the audit reader gets Query only; no
 *   role anywhere has UpdateItem/DeleteItem — audit rows cannot be rewritten.
 */
export class DataStack extends cdk.Stack {
  readonly notesTable: dynamodb.Table;
  readonly auditTable: dynamodb.Table;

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

    this.auditTable = new dynamodb.Table(this, 'AuditTable', {
      partitionKey: { name: 'PK', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'SK', type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      encryption: dynamodb.TableEncryption.AWS_MANAGED,
      // Learning project: allow clean teardown. Production would RETAIN —
      // doubly so for the audit trail.
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    // Operator-facing config lives in Parameter Store (not secrets — this
    // architecture deliberately has none): scripts and tooling read from
    // /secure-notes/* instead of scraping CloudFormation outputs.
    new ssm.StringParameter(this, 'NotesTableParam', {
      parameterName: '/secure-notes/notes-table-name',
      stringValue: this.notesTable.tableName,
    });
    new ssm.StringParameter(this, 'AuditTableParam', {
      parameterName: '/secure-notes/audit-table-name',
      stringValue: this.auditTable.tableName,
    });

    new cdk.CfnOutput(this, 'NotesTableName', { value: this.notesTable.tableName });
    new cdk.CfnOutput(this, 'AuditTableName', { value: this.auditTable.tableName });
  }
}
