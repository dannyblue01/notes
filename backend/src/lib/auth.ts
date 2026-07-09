import type { APIGatewayProxyEvent } from 'aws-lambda';

/**
 * The caller's Cognito user id (`sub` claim), taken from the JWT that API
 * Gateway's authorizer already verified. This — never a client-supplied
 * field — is the identity every authorization decision is made against.
 */
export function callerSub(event: APIGatewayProxyEvent): string | undefined {
  return event.requestContext.authorizer?.claims?.sub;
}

/**
 * The caller's verified email (ID-token claim). Display/audit only — never
 * an authorization input; authorization is always against the sub.
 */
export function callerEmail(event: APIGatewayProxyEvent): string | undefined {
  return event.requestContext.authorizer?.claims?.email;
}
