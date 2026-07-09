import { BatchGetCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import type { APIGatewayProxyEvent } from 'aws-lambda';
import { writeAudit } from '../lib/audit';
import { callerEmail } from '../lib/auth';
import { authorize } from '../lib/authz';
import { ddb, noteKey, TABLE_NAME, userGsiKey } from '../lib/db';
import { apiHandler } from '../lib/handler';
import { jsonResponse } from '../lib/http';
import { noteIdSchema } from '../lib/schemas';

/**
 * Read-only notes endpoints. This function's IAM role can read the notes
 * table (GetItem/Query/BatchGetItem) — it is physically incapable of
 * modifying note data. Its only write permission anywhere is PutItem on the
 * audit table, so reads leave a trail: `viewed` is itself a security event.
 */
export const handler = apiHandler({
  'GET /notes': listNotes,
  'GET /notes/{noteId}': getNote,
});

async function listNotes(event: APIGatewayProxyEvent, sub: string) {
  // One GSI query returns both kinds of item for this user: the META records
  // of notes they own, and the SHARE records of notes shared with them.
  const result = await ddb.send(
    new QueryCommand({
      TableName: TABLE_NAME,
      IndexName: 'GSI1',
      KeyConditionExpression: 'GSI1PK = :user AND begins_with(GSI1SK, :note)',
      ExpressionAttributeValues: { ':user': userGsiKey(sub), ':note': 'NOTE#' },
    }),
  );
  const items = result.Items ?? [];

  const own = items
    .filter((item) => item.SK === 'META')
    .map((item) => ({
      noteId: item.noteId,
      title: item.title,
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
      role: 'owner' as const,
    }));

  // Shared notes need their META fetched for title/timestamps (capped; a v1
  // user shared on >100 notes is not a case we design for).
  const shares = items.filter((item) => typeof item.SK === 'string' && item.SK.startsWith('SHARE#')).slice(0, 100);
  let shared: unknown[] = [];
  if (shares.length > 0) {
    const batch = await ddb.send(
      new BatchGetCommand({
        RequestItems: { [TABLE_NAME]: { Keys: shares.map((s) => noteKey(s.noteId)) } },
      }),
    );
    const metaById = new Map(
      (batch.Responses?.[TABLE_NAME] ?? []).map((m) => [m.noteId, m]),
    );
    shared = shares.flatMap((share) => {
      const meta = metaById.get(share.noteId);
      return meta
        ? [{
            noteId: meta.noteId,
            title: meta.title,
            createdAt: meta.createdAt,
            updatedAt: meta.updatedAt,
            role: share.role,
          }]
        : []; // share record outliving its note is filtered, not an error
    });
  }

  return jsonResponse(event, 200, { notes: [...own, ...shared] });
}

async function getNote(event: APIGatewayProxyEvent, sub: string) {
  const noteId = noteIdSchema.parse(event.pathParameters?.noteId);
  const { meta, role } = await authorize(sub, noteId, 'viewer');

  await writeAudit({ noteId, action: 'viewed', actorId: sub, actorEmail: callerEmail(event) });

  return jsonResponse(event, 200, {
    noteId: meta.noteId,
    title: meta.title,
    content: meta.content,
    createdAt: meta.createdAt,
    updatedAt: meta.updatedAt,
    role,
  });
}
