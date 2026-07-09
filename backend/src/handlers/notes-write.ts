import { randomUUID } from 'node:crypto';
import { ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb';
import { DeleteCommand, PutCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import type { APIGatewayProxyEvent } from 'aws-lambda';
import { writeAudit } from '../lib/audit';
import { callerEmail } from '../lib/auth';
import { authorize } from '../lib/authz';
import { ddb, noteKey, TABLE_NAME, userGsiKey } from '../lib/db';
import { apiHandler } from '../lib/handler';
import { HttpError, jsonResponse, parseJsonBody } from '../lib/http';
import { noteCreateSchema, noteIdSchema, noteUpdateSchema } from '../lib/schemas';

/**
 * Mutating notes endpoints. Every route authorizes against the database via
 * authorize() before writing; the owner-only delete keeps an additional
 * `ownerId = :sub` condition on the write itself as defense in depth.
 * Every successful mutation appends an audit event.
 */
export const handler = apiHandler({
  'POST /notes': createNote,
  'PUT /notes/{noteId}': updateNote,
  'DELETE /notes/{noteId}': deleteNote,
});

async function createNote(event: APIGatewayProxyEvent, sub: string) {
  const input = noteCreateSchema.parse(parseJsonBody(event));

  const noteId = randomUUID();
  const now = new Date().toISOString();
  const note = {
    ...noteKey(noteId),
    noteId,
    ownerId: sub,
    title: input.title,
    content: input.content,
    createdAt: now,
    updatedAt: now,
    GSI1PK: userGsiKey(sub),
    GSI1SK: `NOTE#${noteId}`,
  };

  await ddb.send(
    new PutCommand({
      TableName: TABLE_NAME,
      Item: note,
      ConditionExpression: 'attribute_not_exists(PK)',
    }),
  );

  await writeAudit({ noteId, action: 'created', actorId: sub, actorEmail: callerEmail(event) });

  return jsonResponse(event, 201, {
    noteId,
    title: note.title,
    content: note.content,
    createdAt: now,
    updatedAt: now,
    role: 'owner',
  });
}

async function updateNote(event: APIGatewayProxyEvent, sub: string) {
  const noteId = noteIdSchema.parse(event.pathParameters?.noteId);
  const input = noteUpdateSchema.parse(parseJsonBody(event));

  // Editors may update; sharing/deleting stay owner-only. (authorize() and
  // the write are two steps — a share revoked in between still wins within
  // milliseconds, an accepted v1 tradeoff documented in the threat model.)
  const { role } = await authorize(sub, noteId, 'editor');

  const sets = ['updatedAt = :now'];
  const values: Record<string, unknown> = { ':now': new Date().toISOString() };
  const names: Record<string, string> = {};
  if (input.title !== undefined) {
    sets.push('#title = :title');
    names['#title'] = 'title';
    values[':title'] = input.title;
  }
  if (input.content !== undefined) {
    sets.push('#content = :content');
    names['#content'] = 'content';
    values[':content'] = input.content;
  }

  // Optimistic concurrency: if the client sends the updatedAt it last saw,
  // the write only succeeds if nobody else has touched the note since —
  // otherwise it's a 409, not a silent overwrite.
  let conditionExpression = 'attribute_exists(PK)';
  if (input.updatedAt !== undefined) {
    conditionExpression += ' AND updatedAt = :expectedUpdatedAt';
    values[':expectedUpdatedAt'] = input.updatedAt;
  }

  let result;
  try {
    result = await ddb.send(
      new UpdateCommand({
        TableName: TABLE_NAME,
        Key: noteKey(noteId),
        UpdateExpression: `SET ${sets.join(', ')}`,
        ConditionExpression: conditionExpression,
        ExpressionAttributeValues: values,
        ...(Object.keys(names).length ? { ExpressionAttributeNames: names } : {}),
        ReturnValues: 'ALL_NEW',
      }),
    );
  } catch (err) {
    if (err instanceof ConditionalCheckFailedException && input.updatedAt !== undefined) {
      throw new HttpError(409, 'Note changed since it was loaded');
    }
    throw err;
  }

  await writeAudit({ noteId, action: 'updated', actorId: sub, actorEmail: callerEmail(event) });

  const note = result.Attributes ?? {};
  return jsonResponse(event, 200, {
    noteId: note.noteId,
    title: note.title,
    content: note.content,
    createdAt: note.createdAt,
    updatedAt: note.updatedAt,
    role,
  });
}

async function deleteNote(event: APIGatewayProxyEvent, sub: string) {
  const noteId = noteIdSchema.parse(event.pathParameters?.noteId);
  await authorize(sub, noteId, 'owner');

  await ddb.send(
    new DeleteCommand({
      TableName: TABLE_NAME,
      Key: noteKey(noteId),
      ConditionExpression: 'ownerId = :sub',
      ExpressionAttributeValues: { ':sub': sub },
    }),
  );

  // Clean up share records so grantees don't keep dangling list entries.
  const shares = await ddb.send(
    new QueryCommand({
      TableName: TABLE_NAME,
      KeyConditionExpression: 'PK = :pk AND begins_with(SK, :share)',
      ExpressionAttributeValues: { ':pk': `NOTE#${noteId}`, ':share': 'SHARE#' },
    }),
  );
  for (const share of shares.Items ?? []) {
    await ddb.send(
      new DeleteCommand({ TableName: TABLE_NAME, Key: { PK: share.PK, SK: share.SK } }),
    );
  }

  // The trail outlives the note (audit rows are never deleted), so "who
  // deleted it" stays answerable — but only via the table, since the
  // owner-only API check can no longer resolve an owner. Documented v1 gap.
  await writeAudit({ noteId, action: 'deleted', actorId: sub, actorEmail: callerEmail(event) });

  return jsonResponse(event, 204);
}
