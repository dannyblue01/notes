import * as path from 'node:path';
import * as cdk from 'aws-cdk-lib';
import { Construct } from 'constructs';
import * as apigw from 'aws-cdk-lib/aws-apigateway';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import { NodejsFunction } from 'aws-cdk-lib/aws-lambda-nodejs';
import * as logs from 'aws-cdk-lib/aws-logs';

/**
 * Phase 0: a single hello-world Lambda behind API Gateway, proving the
 * deploy pipeline end to end. Cognito authorizer and real routes arrive in
 * Phases 1–2.
 */
export class ApiStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props?: cdk.StackProps) {
    super(scope, id, props);

    const helloLogGroup = new logs.LogGroup(this, 'HelloFnLogs', {
      retention: logs.RetentionDays.TWO_WEEKS,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    // NodejsFunction creates a dedicated IAM role per function with only the
    // basic execution policy (write its own logs). Every future function gets
    // its own role the same way — that's the least-privilege pattern.
    const helloFn = new NodejsFunction(this, 'HelloFn', {
      entry: path.join(__dirname, '../../backend/src/handlers/hello.ts'),
      handler: 'handler',
      runtime: lambda.Runtime.NODEJS_22_X,
      memorySize: 128,
      timeout: cdk.Duration.seconds(5),
      logGroup: helloLogGroup,
    });

    const api = new apigw.RestApi(this, 'NotesApi', {
      restApiName: 'secure-notes-api',
      deployOptions: {
        stageName: 'v1',
      },
    });

    api.root.addResource('hello').addMethod('GET', new apigw.LambdaIntegration(helloFn));

    new cdk.CfnOutput(this, 'ApiUrl', { value: api.url });
  }
}
