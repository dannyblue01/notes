import { GetCommand } from '@aws-sdk/lib-dynamodb';
import { ddb, noteKey, shareKey, TABLE_NAME } from './db';
import { HttpError } from './http';

export type Role = 'viewer' | 'editor' | 'owner';

const RANK: Record<Role, number> = { viewer: 1, editor: 2, owner: 3 };

export interface NoteAccess {
  meta: Record<string, unknown>;
  role: Role;
}

/**
 * The single authorization gate for notes. Resolves the caller's role from
 * the database (owner via the note record, viewer/editor via a SHARE record)
 * and enforces the required level:
 *
 *   - no access at all  → 404, so callers can't probe which ids exist
 *   - some access, but not enough → 403 (they can already see the note,
 *     hiding its existence buys nothing)
 *
 * Every handler that touches a note goes through this — authorization is
 * enforced server-side per request, never assumed from the UI.
 */
export async function authorize(sub: string, noteId: string, required: Role): Promise<NoteAccess> {
  const meta = (
    await ddb.send(new GetCommand({ TableName: TABLE_NAME, Key: noteKey(noteId) }))
  ).Item;

  let role: Role | undefined;
  if (meta) {
    if (meta.ownerId === sub) {
      role = 'owner';
    } else {
      const share = (
        await ddb.send(new GetCommand({ TableName: TABLE_NAME, Key: shareKey(noteId, sub) }))
      ).Item;
      role = share?.role as Role | undefined;
    }
  }

  if (!meta || !role) {
    throw new HttpError(404, 'Not found');
  }
  if (RANK[role] < RANK[required]) {
    throw new HttpError(403, 'Forbidden');
  }
  return { meta, role };
}
