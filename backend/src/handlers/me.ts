import type { APIGatewayProxyHandler } from 'aws-lambda';
import { jsonResponse } from '../lib/http';

/**
 * Returns the identity of the caller as proven by their JWT.
 *
 * The token was already verified by API Gateway's Cognito authorizer before
 * this code runs — an invalid or missing token never reaches the function.
 * The claims below are therefore trusted input; the request body/params of
 * future endpoints are not.
 */
export const handler: APIGatewayProxyHandler = async (event) => {
  const claims = event.requestContext.authorizer?.claims;
  if (!claims) {
    // Only reachable if the route is misconfigured without an authorizer.
    return jsonResponse(event, 401, { message: 'Unauthorized' });
  }

  return jsonResponse(event, 200, {
    sub: claims.sub,
    email: claims.email,
  });
};
