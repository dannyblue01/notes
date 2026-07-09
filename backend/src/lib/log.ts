/**
 * Structured JSON logging. One line per event, machine-parseable in
 * CloudWatch Logs Insights.
 *
 * Log hygiene rule for this codebase: logs are a data store attackers read.
 * Log identifiers (note ids, user subs, request ids) — never note titles,
 * note content, emails, or tokens. Nothing here enforces that; every call
 * site is responsible for it.
 */
export function log(
  level: 'info' | 'warn' | 'error',
  msg: string,
  fields: Record<string, unknown> = {},
): void {
  console.log(JSON.stringify({ level, msg, ...fields }));
}
