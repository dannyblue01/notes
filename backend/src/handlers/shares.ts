import {
  CognitoIdentityProviderClient,
  ListUsersCommand,
} from '@aws-sdk/client-cognito-identity-provider';
import { DeleteCommand, PutCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import type { APIGatewayProxyEvent } from 'aws-lambda';
import { writeAudit } from '../lib/audit';
import { callerEmail } from '../lib/auth';
import { authorize } from '../lib/authz';
import { ddb, shareKey, TABLE_NAME, userGsiKey } from '../lib/db';
import { apiHandler } from '../lib/handler';
import { BadRequestError, HttpError, jsonResponse, parseJsonBody } from '../lib/http';
import { noteIdSchema, shareCreateSchema, userIdSchema } from '../lib/schemas';

const cognito = new CognitoIdentityProviderClient({});
const USER_POOL_ID = process.env.USER_POOL_ID ?? '';

/**
 * Share management — owner-only, all three routes. Editors deliberately
 * cannot grant access: that would let any grantee escalate others (or
 * themselves, via a second account) without the owner's involvement.
 *
 * Note: sharing-by-email necessarily confirms whether an email has an
 * account. Accepted v1 tradeoff (same as mainstream document-sharing UIs),
 * mitigated by authentication being required and rate limiting (Phase 4).
 */
export const handler = apiHandler({
  'GET /notes/{noteId}/shares': listShares,
  'PUT /notes/{noteId}/shares': putShare,
  'DELETE /notes/{noteId}/shares/{userId}': deleteShare,
});

async function listShares(event: APIGatewayProxyEvent, sub: string) {
  const noteId = noteIdSchema.parse(event.pathParameters?.noteId);
  await authorize(sub, noteId, 'owner');

  const result = await ddb.send(
    new QueryCommand({
      TableName: TABLE_NAME,
      KeyConditionExpression: 'PK = :pk AND begins_with(SK, :share)',
      ExpressionAttributeValues: { ':pk': `NOTE#${noteId}`, ':share': 'SHARE#' },
    }),
  );

  const shares = (result.Items ?? []).map((item) => ({
    userId: item.granteeId,
    email: item.email,
    role: item.role,
    createdAt: item.createdAt,
  }));
  return jsonResponse(event, 200, { shares });
}

async function putShare(event: APIGatewayProxyEvent, sub: string) {
  const noteId = noteIdSchema.parse(event.pathParameters?.noteId);
  const input = shareCreateSchema.parse(parseJsonBody(event));
  await authorize(sub, noteId, 'owner');

  // Resolve the grantee's stable id. The email is only for lookup/display —
  // authorization is always against the immutable Cognito sub.
  const lookup = await cognito.send(
    new ListUsersCommand({
      UserPoolId: USER_POOL_ID,
      Filter: `email = "${input.email.replaceAll('"', '')}"`,
      Limit: 1,
    }),
  );
  const grantee = lookup.Users?.[0];
  const granteeId = grantee?.Attributes?.find((a) => a.Name === 'sub')?.Value;
  if (!grantee || !granteeId) {
    throw new HttpError(404, 'No user with that email');
  }
  if (granteeId === sub) {
    throw new BadRequestError('You already own this note');
  }

  const now = new Date().toISOString();
  // Put is an upsert: sharing again with a different role updates the grant.
  await ddb.send(
    new PutCommand({
      TableName: TABLE_NAME,
      Item: {
        ...shareKey(noteId, granteeId),
        noteId,
        granteeId,
        email: input.email,
        role: input.role,
        createdAt: now,
        GSI1PK: userGsiKey(granteeId),
        GSI1SK: `NOTE#${noteId}`,
      },
    }),
  );

  await writeAudit({
    noteId,
    action: 'shared',
    actorId: sub,
    actorEmail: callerEmail(event),
    targetUserId: granteeId,
    targetEmail: input.email,
    targetRole: input.role,
  });

  return jsonResponse(event, 200, { userId: granteeId, email: input.email, role: input.role });
}

async function deleteShare(event: APIGatewayProxyEvent, sub: string) {
  const noteId = noteIdSchema.parse(event.pathParameters?.noteId);
  const userId = userIdSchema.parse(event.pathParameters?.userId);
  await authorize(sub, noteId, 'owner');

  // Condition → 404 for a grant that doesn't exist (via the shared handler).
  const deleted = await ddb.send(
    new DeleteCommand({
      TableName: TABLE_NAME,
      Key: shareKey(noteId, userId),
      ConditionExpression: 'attribute_exists(PK)',
      ReturnValues: 'ALL_OLD',
    }),
  );

  await writeAudit({
    noteId,
    action: 'unshared',
    actorId: sub,
    actorEmail: callerEmail(event),
    targetUserId: userId,
    targetEmail: deleted.Attributes?.email as string | undefined,
    targetRole: deleted.Attributes?.role as string | undefined,
  });

  return jsonResponse(event, 204);
}
