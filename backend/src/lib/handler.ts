import { ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb';
import type {
  APIGatewayProxyEvent,
  APIGatewayProxyHandler,
  APIGatewayProxyResult,
} from 'aws-lambda';
import { ZodError } from 'zod';
import { callerSub } from './auth';
import { HttpError, jsonResponse } from './http';

type RouteFn = (event: APIGatewayProxyEvent, sub: string) => Promise<APIGatewayProxyResult>;

/**
 * Shared handler shell: every route gets an authenticated caller (`sub`) or
 * the request dies at 401, and every error maps to a deliberate status —
 * validation → 400, authorization → 403/404, everything unexpected → an
 * opaque 500 with the details kept in the logs, never in the response.
 */
export function apiHandler(routes: Record<string, RouteFn>): APIGatewayProxyHandler {
  return async (event) => {
    const sub = callerSub(event);
    if (!sub) {
      return jsonResponse(event, 401, { message: 'Unauthorized' });
    }

    try {
      const route = routes[`${event.httpMethod} ${event.resource}`];
      if (!route) {
        return jsonResponse(event, 404, { message: 'Not found' });
      }
      return await route(event, sub);
    } catch (err) {
      if (err instanceof ZodError) {
        return jsonResponse(event, 400, { message: 'Validation failed', issues: err.issues });
      }
      if (err instanceof HttpError) {
        return jsonResponse(event, err.status, { message: err.message });
      }
      if (err instanceof ConditionalCheckFailedException) {
        // Failed write condition: no such item, or caller lacks the rights
        // the condition encodes — indistinguishable on purpose.
        return jsonResponse(event, 404, { message: 'Not found' });
      }
      console.error(JSON.stringify({ level: 'error', route: event.resource, err: String(err) }));
      return jsonResponse(event, 500, { message: 'Internal error' });
    }
  };
}
