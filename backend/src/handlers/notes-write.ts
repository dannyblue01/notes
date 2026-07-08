import { randomUUID } from 'node:crypto';
import { ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb';
import { DeleteCommand, PutCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import type { APIGatewayProxyEvent, APIGatewayProxyHandler } from 'aws-lambda';
import { ZodError } from 'zod';
import { callerSub } from '../lib/auth';
import { ddb, noteKey, TABLE_NAME, userGsiKey } from '../lib/db';
import { BadRequestError, jsonResponse, parseJsonBody } from '../lib/http';
import { noteCreateSchema, noteIdSchema, noteUpdateSchema } from '../lib/schemas';

/**
 * Mutating notes endpoints. Ownership is enforced *inside* DynamoDB via
 * condition expressions (`ownerId = :sub`) rather than read-then-write in
 * application code — the check and the write are one atomic operation, so
 * there is no window in which they can disagree.
 */
export const handler: APIGatewayProxyHandler = async (event) => {
  const sub = callerSub(event);
  if (!sub) {
    return jsonResponse(event, 401, { message: 'Unauthorized' });
  }

  try {
    switch (`${event.httpMethod} ${event.resource}`) {
      case 'POST /notes':
        return await createNote(event, sub);
      case 'PUT /notes/{noteId}':
        return await updateNote(event, sub);
      case 'DELETE /notes/{noteId}':
        return await deleteNote(event, sub);
      default:
        return jsonResponse(event, 404, { message: 'Not found' });
    }
  } catch (err) {
    if (err instanceof ZodError) {
      return jsonResponse(event, 400, { message: 'Validation failed', issues: err.issues });
    }
    if (err instanceof BadRequestError) {
      return jsonResponse(event, 400, { message: err.message });
    }
    if (err instanceof ConditionalCheckFailedException) {
      // Not the owner, or no such note — indistinguishable on purpose.
      return jsonResponse(event, 404, { message: 'Not found' });
    }
    console.error(JSON.stringify({ level: 'error', route: event.resource, err: String(err) }));
    return jsonResponse(event, 500, { message: 'Internal error' });
  }
};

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

  return jsonResponse(event, 201, {
    noteId,
    title: note.title,
    content: note.content,
    createdAt: now,
    updatedAt: now,
  });
}

async function updateNote(event: APIGatewayProxyEvent, sub: string) {
  const noteId = noteIdSchema.parse(event.pathParameters?.noteId);
  const input = noteUpdateSchema.parse(parseJsonBody(event));

  const sets = ['updatedAt = :now'];
  const values: Record<string, unknown> = { ':now': new Date().toISOString(), ':sub': sub };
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

  const result = await ddb.send(
    new UpdateCommand({
      TableName: TABLE_NAME,
      Key: noteKey(noteId),
      UpdateExpression: `SET ${sets.join(', ')}`,
      ConditionExpression: 'ownerId = :sub',
      ExpressionAttributeValues: values,
      ...(Object.keys(names).length ? { ExpressionAttributeNames: names } : {}),
      ReturnValues: 'ALL_NEW',
    }),
  );

  const note = result.Attributes ?? {};
  return jsonResponse(event, 200, {
    noteId: note.noteId,
    title: note.title,
    content: note.content,
    createdAt: note.createdAt,
    updatedAt: note.updatedAt,
  });
}

async function deleteNote(event: APIGatewayProxyEvent, sub: string) {
  const noteId = noteIdSchema.parse(event.pathParameters?.noteId);

  await ddb.send(
    new DeleteCommand({
      TableName: TABLE_NAME,
      Key: noteKey(noteId),
      ConditionExpression: 'ownerId = :sub',
      ExpressionAttributeValues: { ':sub': sub },
    }),
  );

  return jsonResponse(event, 204);
}
