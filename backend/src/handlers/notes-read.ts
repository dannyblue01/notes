import { GetCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import type { APIGatewayProxyEvent, APIGatewayProxyHandler } from 'aws-lambda';
import { ZodError } from 'zod';
import { callerSub } from '../lib/auth';
import { ddb, noteKey, TABLE_NAME, userGsiKey } from '../lib/db';
import { jsonResponse } from '../lib/http';
import { noteIdSchema } from '../lib/schemas';

/**
 * Read-only notes endpoints. This function's IAM role can GetItem/Query the
 * notes table and nothing else — it is physically incapable of modifying data.
 */
export const handler: APIGatewayProxyHandler = async (event) => {
  const sub = callerSub(event);
  if (!sub) {
    return jsonResponse(event, 401, { message: 'Unauthorized' });
  }

  try {
    switch (`${event.httpMethod} ${event.resource}`) {
      case 'GET /notes':
        return await listNotes(event, sub);
      case 'GET /notes/{noteId}':
        return await getNote(event, sub);
      default:
        return jsonResponse(event, 404, { message: 'Not found' });
    }
  } catch (err) {
    if (err instanceof ZodError) {
      return jsonResponse(event, 400, { message: 'Validation failed', issues: err.issues });
    }
    // Log the error server-side; the client gets no internals (no stack
    // traces, no table names) — error messages are also an attack surface.
    console.error(JSON.stringify({ level: 'error', route: event.resource, err: String(err) }));
    return jsonResponse(event, 500, { message: 'Internal error' });
  }
};

async function listNotes(event: APIGatewayProxyEvent, sub: string) {
  const result = await ddb.send(
    new QueryCommand({
      TableName: TABLE_NAME,
      IndexName: 'GSI1',
      KeyConditionExpression: 'GSI1PK = :user AND begins_with(GSI1SK, :note)',
      ExpressionAttributeValues: { ':user': userGsiKey(sub), ':note': 'NOTE#' },
    }),
  );

  const notes = (result.Items ?? []).map((item) => ({
    noteId: item.noteId,
    title: item.title,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
  }));
  return jsonResponse(event, 200, { notes });
}

async function getNote(event: APIGatewayProxyEvent, sub: string) {
  const noteId = noteIdSchema.parse(event.pathParameters?.noteId);

  const result = await ddb.send(
    new GetCommand({ TableName: TABLE_NAME, Key: noteKey(noteId) }),
  );

  // Same 404 whether the note doesn't exist or belongs to someone else:
  // a 403 would confirm to an attacker that the guessed id is real.
  const note = result.Item;
  if (!note || note.ownerId !== sub) {
    return jsonResponse(event, 404, { message: 'Not found' });
  }

  return jsonResponse(event, 200, {
    noteId: note.noteId,
    title: note.title,
    content: note.content,
    createdAt: note.createdAt,
    updatedAt: note.updatedAt,
  });
}
