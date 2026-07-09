import { randomUUID } from 'node:crypto';
import { PutCommand } from '@aws-sdk/lib-dynamodb';
import { ddb } from './db';
import { log } from './log';

export const AUDIT_TABLE_NAME = process.env.AUDIT_TABLE_NAME ?? '';

export type AuditAction = 'created' | 'viewed' | 'updated' | 'shared' | 'unshared' | 'deleted';

export interface AuditInput {
  noteId: string;
  action: AuditAction;
  /** Cognito sub of who acted (from the verified JWT, never client input). */
  actorId: string;
  actorEmail?: string;
  /** For share/unshare: who the grant was about. */
  targetUserId?: string;
  targetEmail?: string;
  targetRole?: string;
}

/**
 * Appends one audit event: PK=NOTE#<noteId>, SK=<ISO timestamp>#<eventId>,
 * so a note's trail reads back in time order with one Query. Emails are
 * stored for display; the identifiers of record are the immutable subs.
 *
 * Append-only is enforced by IAM, not code: handler roles hold PutItem on
 * this table and nothing else, so no compromise of app code can rewrite
 * history. v1 tradeoff: the write is best-effort *after* the action — a
 * failed audit write is logged loudly but doesn't fail a request that
 * already succeeded. (Transactional action+audit is a documented next step.)
 */
export async function writeAudit(input: AuditInput): Promise<void> {
  const at = new Date().toISOString();
  const eventId = randomUUID();
  try {
    await ddb.send(
      new PutCommand({
        TableName: AUDIT_TABLE_NAME,
        Item: {
          PK: `NOTE#${input.noteId}`,
          SK: `${at}#${eventId}`,
          eventId,
          at,
          ...input,
        },
        ConditionExpression: 'attribute_not_exists(SK)',
      }),
    );
  } catch (err) {
    log('error', 'audit write failed', {
      noteId: input.noteId,
      action: input.action,
      err: String(err),
    });
  }
}
