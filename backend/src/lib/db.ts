import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';

// No credentials anywhere in code: the SDK picks up the Lambda's own
// execution role, which is scoped per function in the CDK stacks.
export const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}), {
  marshallOptions: { removeUndefinedValues: true },
});

export const TABLE_NAME = process.env.TABLE_NAME ?? '';

/** Key helpers — single source of truth for the single-table key shapes. */
export const noteKey = (noteId: string) => ({ PK: `NOTE#${noteId}`, SK: 'META' });
export const shareKey = (noteId: string, userId: string) => ({
  PK: `NOTE#${noteId}`,
  SK: `SHARE#${userId}`,
});
export const userGsiKey = (userId: string) => `USER#${userId}`;
