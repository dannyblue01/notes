import * as cdk from 'aws-cdk-lib';
import { Construct } from 'constructs';
import * as cognito from 'aws-cdk-lib/aws-cognito';

export interface AuthStackProps extends cdk.StackProps {
  /**
   * Deployed site origin, registered as OAuth callback/logout target.
   * Absent while the account awaits CloudFront verification (`-c cdn=off`) —
   * only localhost dev is a valid callback then.
   */
  siteOrigin?: string;
}

const DEV_ORIGIN = 'http://localhost:5173';

/**
 * Identity layer: Cognito User Pool with hosted login.
 *
 * The SPA is a public OAuth client — it cannot keep a secret — so it uses
 * Authorization Code + PKCE against Cognito's hosted UI. Tokens are minted
 * and signed by Cognito; the API only ever sees (and verifies) the JWT.
 */
export class AuthStack extends cdk.Stack {
  readonly userPool: cognito.UserPool;
  readonly userPoolClient: cognito.UserPoolClient;
  readonly cognitoDomainUrl: string;

  constructor(scope: Construct, id: string, props: AuthStackProps) {
    super(scope, id, props);

    this.userPool = new cognito.UserPool(this, 'UserPool', {
      selfSignUpEnabled: true,
      signInAliases: { email: true },
      autoVerify: { email: true },
      passwordPolicy: {
        minLength: 12,
        requireLowercase: true,
        requireUppercase: true,
        requireDigits: true,
        requireSymbols: false, // length beats symbol rules; 12+ mixed-case+digit
      },
      // TOTP available from day one; enforcement/enrollment UX is Phase 4.
      mfa: cognito.Mfa.OPTIONAL,
      mfaSecondFactor: { otp: true, sms: false }, // no SMS: SIM-swap risk + cost
      accountRecovery: cognito.AccountRecovery.EMAIL_ONLY,
      // Learning project: allow clean teardown. Production would RETAIN.
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    const domain = this.userPool.addDomain('HostedDomain', {
      cognitoDomain: { domainPrefix: `secure-notes-${this.account}` },
    });
    this.cognitoDomainUrl = domain.baseUrl();

    this.userPoolClient = this.userPool.addClient('SpaClient', {
      generateSecret: false, // public client: PKCE instead of a secret
      // Identical error for "wrong password" and "no such user" — prevents
      // username enumeration.
      preventUserExistenceErrors: true,
      oAuth: {
        flows: { authorizationCodeGrant: true },
        scopes: [cognito.OAuthScope.OPENID, cognito.OAuthScope.EMAIL, cognito.OAuthScope.PROFILE],
        callbackUrls: [`${DEV_ORIGIN}/`, ...(props.siteOrigin ? [`${props.siteOrigin}/`] : [])],
        logoutUrls: [`${DEV_ORIGIN}/`, ...(props.siteOrigin ? [`${props.siteOrigin}/`] : [])],
      },
      accessTokenValidity: cdk.Duration.minutes(60),
      idTokenValidity: cdk.Duration.minutes(60),
      // Short-ish refresh window: a stolen refresh token ages out same-day.
      refreshTokenValidity: cdk.Duration.hours(12),
    });

    // Test-only client for the automated security smoke tests: no OAuth, and
    // its ADMIN_USER_PASSWORD_AUTH flow is callable only by IAM principals
    // holding cognito-idp:AdminInitiateAuth — not by the public.
    const testClient = this.userPool.addClient('IntegrationTestClient', {
      generateSecret: false,
      disableOAuth: true,
      authFlows: { adminUserPassword: true },
      preventUserExistenceErrors: true,
    });
    new cdk.CfnOutput(this, 'TestClientId', { value: testClient.userPoolClientId });

    new cdk.CfnOutput(this, 'UserPoolId', { value: this.userPool.userPoolId });
    new cdk.CfnOutput(this, 'UserPoolClientId', { value: this.userPoolClient.userPoolClientId });
    new cdk.CfnOutput(this, 'CognitoDomainUrl', { value: this.cognitoDomainUrl });
  }
}
