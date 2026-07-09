import { QueryCommand } from '@aws-sdk/lib-dynamodb';
import type { APIGatewayProxyEvent } from 'aws-lambda';
import { AUDIT_TABLE_NAME } from '../lib/audit';
import { authorize } from '../lib/authz';
import { ddb } from '../lib/db';
import { apiHandler } from '../lib/handler';
import { jsonResponse } from '../lib/http';
import { noteIdSchema } from '../lib/schemas';

/**
 * Audit trail reader — owner-only: knowing who looked at a note is the
 * owner's information, not the grantees'. This function's role holds Query
 * on the audit table and GetItem on the notes table (to resolve ownership);
 * it cannot write anything anywhere, so exposing it adds no tampering risk.
 */
export const handler = apiHandler({
  'GET /notes/{noteId}/audit': getAuditTrail,
});

async function getAuditTrail(event: APIGatewayProxyEvent, sub: string) {
  const noteId = noteIdSchema.parse(event.pathParameters?.noteId);
  await authorize(sub, noteId, 'owner');

  // Newest first; 50 events cover the demo and any sane v1 note history.
  const result = await ddb.send(
    new QueryCommand({
      TableName: AUDIT_TABLE_NAME,
      KeyConditionExpression: 'PK = :pk',
      ExpressionAttributeValues: { ':pk': `NOTE#${noteId}` },
      ScanIndexForward: false,
      Limit: 50,
    }),
  );

  const events = (result.Items ?? []).map((item) => ({
    at: item.at,
    action: item.action,
    actorId: item.actorId,
    actorEmail: item.actorEmail,
    targetUserId: item.targetUserId,
    targetEmail: item.targetEmail,
    targetRole: item.targetRole,
  }));

  return jsonResponse(event, 200, { events });
}
