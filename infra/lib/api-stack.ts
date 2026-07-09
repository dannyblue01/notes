import * as path from 'node:path';
import * as cdk from 'aws-cdk-lib';
import { Construct } from 'constructs';
import * as apigw from 'aws-cdk-lib/aws-apigateway';
import * as cognito from 'aws-cdk-lib/aws-cognito';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import { NodejsFunction, NodejsFunctionProps } from 'aws-cdk-lib/aws-lambda-nodejs';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as ssm from 'aws-cdk-lib/aws-ssm';

export interface ApiStackProps extends cdk.StackProps {
  userPool: cognito.IUserPool;
  notesTable: dynamodb.ITable;
  auditTable: dynamodb.ITable;
  /** Deployed site origin; absent while CloudFront awaits account verification. */
  siteOrigin?: string;
}

const DEV_ORIGIN = 'http://localhost:5173';

/**
 * REST API. Routes are unauthenticated only when explicitly declared so
 * (/hello is the deliberate exception proving the pipeline); everything else
 * sits behind the Cognito authorizer, which verifies the JWT signature,
 * expiry, and issuer before any Lambda runs.
 */
export class ApiStack extends cdk.Stack {
  /** Invoke URL of the deployed stage, with trailing slash. */
  readonly apiUrl: string;

  constructor(scope: Construct, id: string, props: ApiStackProps) {
    super(scope, id, props);

    const allowedOrigins = [DEV_ORIGIN, ...(props.siteOrigin ? [props.siteOrigin] : [])];

    // NodejsFunction creates a dedicated IAM role per function with only the
    // basic execution policy (write its own logs). Every future function gets
    // its own role the same way — that's the least-privilege pattern.
    const fnDefaults = (name: string): NodejsFunctionProps => ({
      entry: path.join(__dirname, `../../backend/src/handlers/${name}.ts`),
      handler: 'handler',
      runtime: lambda.Runtime.NODEJS_22_X,
      memorySize: 128,
      timeout: cdk.Duration.seconds(5),
      environment: {
        ALLOWED_ORIGINS: allowedOrigins.join(','),
        TABLE_NAME: props.notesTable.tableName,
        AUDIT_TABLE_NAME: props.auditTable.tableName,
      },
      logGroup: new logs.LogGroup(this, `${name}FnLogs`, {
        retention: logs.RetentionDays.TWO_WEEKS,
        removalPolicy: cdk.RemovalPolicy.DESTROY,
      }),
    });

    const helloFn = new NodejsFunction(this, 'HelloFn', fnDefaults('hello'));
    const meFn = new NodejsFunction(this, 'MeFn', fnDefaults('me'));
    const notesReadFn = new NodejsFunction(this, 'NotesReadFn', fnDefaults('notes-read'));
    const notesWriteFn = new NodejsFunction(this, 'NotesWriteFn', fnDefaults('notes-write'));
    const auditFn = new NodejsFunction(this, 'AuditFn', fnDefaults('audit'));
    const sharesFn = new NodejsFunction(this, 'SharesFn', {
      ...fnDefaults('shares'),
      environment: {
        ALLOWED_ORIGINS: allowedOrigins.join(','),
        TABLE_NAME: props.notesTable.tableName,
        AUDIT_TABLE_NAME: props.auditTable.tableName,
        USER_POOL_ID: props.userPool.userPoolId,
      },
    });

    // Least privilege, function by function: the read path cannot write;
    // the write path reads only to authorize; only the shares function can
    // look up users — and none of them can Scan.
    props.notesTable.grant(notesReadFn, 'dynamodb:GetItem', 'dynamodb:Query', 'dynamodb:BatchGetItem');
    props.notesTable.grant(
      notesWriteFn,
      'dynamodb:GetItem',
      'dynamodb:Query',
      'dynamodb:PutItem',
      'dynamodb:UpdateItem',
      'dynamodb:DeleteItem',
    );
    props.notesTable.grant(
      sharesFn,
      'dynamodb:GetItem',
      'dynamodb:Query',
      'dynamodb:PutItem',
      'dynamodb:DeleteItem',
    );
    sharesFn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['cognito-idp:ListUsers'],
        resources: [props.userPool.userPoolArn],
      }),
    );

    // Audit table: append-only by IAM construction. The three handler roles
    // can PutItem and nothing else (no Update/Delete — history can't be
    // rewritten, no Query — grantees can't be snooped); the audit reader can
    // Query and nothing else, plus GetItem on the notes table to resolve
    // ownership for its owner-only check.
    props.auditTable.grant(notesReadFn, 'dynamodb:PutItem');
    props.auditTable.grant(notesWriteFn, 'dynamodb:PutItem');
    props.auditTable.grant(sharesFn, 'dynamodb:PutItem');
    props.auditTable.grant(auditFn, 'dynamodb:Query');
    props.notesTable.grant(auditFn, 'dynamodb:GetItem');

    const api = new apigw.RestApi(this, 'NotesApi', {
      restApiName: 'secure-notes-api',
      deployOptions: {
        stageName: 'v1',
        // Stage-wide throttling: one layer of the brute-force/abuse story
        // (Cognito lockout guards credentials; this caps API hammering).
        // Generous for humans, cheap insurance against scripts and bill
        // surprises on a pay-per-request backend.
        throttlingRateLimit: 10,
        throttlingBurstLimit: 20,
      },
      defaultCorsPreflightOptions: {
        allowOrigins: allowedOrigins,
        allowMethods: apigw.Cors.ALL_METHODS,
        allowHeaders: apigw.Cors.DEFAULT_HEADERS, // includes Authorization
        maxAge: cdk.Duration.hours(1),
      },
    });

    // Authorizer-rejected requests never reach a Lambda, so API Gateway's own
    // error responses need CORS headers too — otherwise every 401 in the
    // browser masquerades as a CORS failure.
    new apigw.GatewayResponse(this, 'Default4xxCors', {
      restApi: api,
      type: apigw.ResponseType.DEFAULT_4XX,
      responseHeaders: { 'Access-Control-Allow-Origin': "'*'" },
    });
    new apigw.GatewayResponse(this, 'Default5xxCors', {
      restApi: api,
      type: apigw.ResponseType.DEFAULT_5XX,
      responseHeaders: { 'Access-Control-Allow-Origin': "'*'" },
    });

    const authorizer = new apigw.CognitoUserPoolsAuthorizer(this, 'CognitoAuthorizer', {
      cognitoUserPools: [props.userPool],
    });
    const authorized: apigw.MethodOptions = {
      authorizer,
      authorizationType: apigw.AuthorizationType.COGNITO,
    };

    api.root.addResource('hello').addMethod('GET', new apigw.LambdaIntegration(helloFn));
    api.root.addResource('me').addMethod('GET', new apigw.LambdaIntegration(meFn), authorized);

    const notes = api.root.addResource('notes');
    notes.addMethod('GET', new apigw.LambdaIntegration(notesReadFn), authorized);
    notes.addMethod('POST', new apigw.LambdaIntegration(notesWriteFn), authorized);
    const note = notes.addResource('{noteId}');
    note.addMethod('GET', new apigw.LambdaIntegration(notesReadFn), authorized);
    note.addMethod('PUT', new apigw.LambdaIntegration(notesWriteFn), authorized);
    note.addMethod('DELETE', new apigw.LambdaIntegration(notesWriteFn), authorized);

    const shares = note.addResource('shares');
    shares.addMethod('GET', new apigw.LambdaIntegration(sharesFn), authorized);
    shares.addMethod('PUT', new apigw.LambdaIntegration(sharesFn), authorized);
    shares
      .addResource('{userId}')
      .addMethod('DELETE', new apigw.LambdaIntegration(sharesFn), authorized);

    note.addResource('audit').addMethod('GET', new apigw.LambdaIntegration(auditFn), authorized);

    this.apiUrl = api.url;
    new ssm.StringParameter(this, 'ApiUrlParam', {
      parameterName: '/secure-notes/api-url',
      stringValue: api.url,
    });
    new cdk.CfnOutput(this, 'ApiUrl', { value: api.url });
  }
}
