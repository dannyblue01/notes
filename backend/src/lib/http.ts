import type { APIGatewayProxyEvent, APIGatewayProxyResult } from 'aws-lambda';

/**
 * Builds a JSON response with CORS headers. The browser only gets
 * Access-Control-Allow-Origin when the request's Origin is on the allowlist
 * (ALLOWED_ORIGINS env var) — we never reflect arbitrary origins.
 */
export function jsonResponse(
  event: APIGatewayProxyEvent,
  statusCode: number,
  body?: unknown,
): APIGatewayProxyResult {
  const allowed = (process.env.ALLOWED_ORIGINS ?? '').split(',').filter(Boolean);
  const origin = event.headers?.origin ?? event.headers?.Origin;

  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (origin && allowed.includes(origin)) {
    headers['Access-Control-Allow-Origin'] = origin;
    headers['Vary'] = 'Origin';
  }

  return { statusCode, headers, body: body === undefined ? '' : JSON.stringify(body) };
}

/** Parses the request body as JSON; malformed input is a plain 400, not a 500. */
export function parseJsonBody(event: APIGatewayProxyEvent): unknown {
  try {
    return JSON.parse(event.body ?? '{}');
  } catch {
    throw new BadRequestError('Request body is not valid JSON');
  }
}

/** An error with a deliberate client-facing status and message. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export class BadRequestError extends HttpError {
  constructor(message: string) {
    super(400, message);
  }
}

