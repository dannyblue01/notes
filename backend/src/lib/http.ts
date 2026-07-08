import type { APIGatewayProxyEvent, APIGatewayProxyResult } from 'aws-lambda';

/**
 * Builds a JSON response with CORS headers. The browser only gets
 * Access-Control-Allow-Origin when the request's Origin is on the allowlist
 * (ALLOWED_ORIGINS env var) — we never reflect arbitrary origins.
 */
export function jsonResponse(
  event: APIGatewayProxyEvent,
  statusCode: number,
  body: unknown,
): APIGatewayProxyResult {
  const allowed = (process.env.ALLOWED_ORIGINS ?? '').split(',').filter(Boolean);
  const origin = event.headers?.origin ?? event.headers?.Origin;

  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (origin && allowed.includes(origin)) {
    headers['Access-Control-Allow-Origin'] = origin;
    headers['Vary'] = 'Origin';
  }

  return { statusCode, headers, body: JSON.stringify(body) };
}
