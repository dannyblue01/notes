import { ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb';
import type {
  APIGatewayProxyEvent,
  APIGatewayProxyHandler,
  APIGatewayProxyResult,
} from 'aws-lambda';
import { ZodError } from 'zod';
import { callerSub } from './auth';
import { HttpError, jsonResponse } from './http';
import { log } from './log';

type RouteFn = (event: APIGatewayProxyEvent, sub: string) => Promise<APIGatewayProxyResult>;

/**
 * Shared handler shell: every route gets an authenticated caller (`sub`) or
 * the request dies at 401, and every error maps to a deliberate status —
 * validation → 400, authorization → 403/404, everything unexpected → an
 * opaque 500 with the details kept in the logs, never in the response.
 *
 * Every request emits one structured log line: method, route, status, actor
 * sub, request id, latency. Ids only — request/response bodies and path
 * parameters (which are just note ids, but still) stay out of the logs.
 */
export function apiHandler(routes: Record<string, RouteFn>): APIGatewayProxyHandler {
  return async (event) => {
    const started = Date.now();
    const finish = (res: APIGatewayProxyResult, sub?: string): APIGatewayProxyResult => {
      log('info', 'request', {
        method: event.httpMethod,
        route: event.resource,
        status: res.statusCode,
        sub,
        requestId: event.requestContext.requestId,
        ms: Date.now() - started,
      });
      return res;
    };

    const sub = callerSub(event);
    if (!sub) {
      return finish(jsonResponse(event, 401, { message: 'Unauthorized' }));
    }

    try {
      const route = routes[`${event.httpMethod} ${event.resource}`];
      if (!route) {
        return finish(jsonResponse(event, 404, { message: 'Not found' }), sub);
      }
      return finish(await route(event, sub), sub);
    } catch (err) {
      if (err instanceof ZodError) {
        return finish(
          jsonResponse(event, 400, { message: 'Validation failed', issues: err.issues }),
          sub,
        );
      }
      if (err instanceof HttpError) {
        return finish(jsonResponse(event, err.status, { message: err.message }), sub);
      }
      if (err instanceof ConditionalCheckFailedException) {
        // Failed write condition: no such item, or caller lacks the rights
        // the condition encodes — indistinguishable on purpose.
        return finish(jsonResponse(event, 404, { message: 'Not found' }), sub);
      }
      log('error', 'unhandled error', {
        route: event.resource,
        requestId: event.requestContext.requestId,
        err: String(err),
      });
      return finish(jsonResponse(event, 500, { message: 'Internal error' }), sub);
    }
  };
}
