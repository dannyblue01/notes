export type Role = 'viewer' | 'editor' | 'owner';

export interface NoteSummary {
  noteId: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  role: Role;
}

export interface Note extends NoteSummary {
  content: string;
}

export interface Share {
  userId: string;
  email: string;
  role: 'viewer' | 'editor';
  createdAt?: string;
}

export interface AuditEvent {
  at: string;
  action: 'created' | 'viewed' | 'updated' | 'shared' | 'unshared' | 'deleted';
  actorId: string;
  actorEmail?: string;
  targetUserId?: string;
  targetEmail?: string;
  targetRole?: string;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** Thin fetch wrapper: attaches the current JWT, surfaces API errors typed. */
export class ApiClient {
  constructor(
    private readonly apiUrl: string,
    private readonly token: () => string | undefined,
  ) {}

  private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await fetch(`${this.apiUrl}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${this.token() ?? ''}`,
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    if (res.status === 204) {
      return undefined as T;
    }
    const json = await res.json().catch(() => undefined);
    if (!res.ok) {
      throw new ApiError(res.status, (json as { message?: string })?.message ?? res.statusText);
    }
    return json as T;
  }

  listNotes = () => this.request<{ notes: NoteSummary[] }>('GET', 'notes');
  getNote = (id: string) => this.request<Note>('GET', `notes/${id}`);
  createNote = (title: string, content: string) =>
    this.request<Note>('POST', 'notes', { title, content });
  updateNote = (id: string, patch: { title?: string; content?: string }) =>
    this.request<Note>('PUT', `notes/${id}`, patch);
  deleteNote = (id: string) => this.request<void>('DELETE', `notes/${id}`);

  listShares = (id: string) => this.request<{ shares: Share[] }>('GET', `notes/${id}/shares`);
  putShare = (id: string, email: string, role: 'viewer' | 'editor') =>
    this.request<Share>('PUT', `notes/${id}/shares`, { email, role });
  deleteShare = (id: string, userId: string) =>
    this.request<void>('DELETE', `notes/${id}/shares/${userId}`);

  getAudit = (id: string) => this.request<{ events: AuditEvent[] }>('GET', `notes/${id}/audit`);
}
