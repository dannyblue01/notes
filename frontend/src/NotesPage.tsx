import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from 'react-oidc-context';
import { ApiClient, AuditEvent, friendlyMessage, Note, NoteSummary, Share } from './api';
import type { AppConfig } from './config';

export function NotesPage({ config }: { config: AppConfig }) {
  const auth = useAuth();
  const api = useMemo(
    () => new ApiClient(config.apiUrl, () => auth.user?.id_token),
    [config.apiUrl, auth.user?.id_token],
  );

  const [notes, setNotes] = useState<NoteSummary[]>([]);
  const [selected, setSelected] = useState<Note | null>(null);
  const [error, setError] = useState('');
  const [opening, setOpening] = useState(false);
  const [creating, setCreating] = useState(false);

  // Tracks whether the currently-open note has unsaved edits, so switching
  // notes or starting a new one can warn before discarding them.
  const dirtyRef = useRef(false);
  const handleDirtyChange = useCallback((dirty: boolean) => {
    dirtyRef.current = dirty;
  }, []);
  const confirmDiscard = () =>
    !dirtyRef.current || window.confirm('You have unsaved changes. Discard them?');

  const refreshList = useCallback(async () => {
    try {
      const { notes } = await api.listNotes();
      setNotes(notes.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)));
    } catch (err) {
      setError(friendlyMessage(err));
    }
  }, [api]);

  useEffect(() => {
    void refreshList();
  }, [refreshList]);

  const openNote = async (noteId: string) => {
    if (selected?.noteId === noteId || !confirmDiscard()) return;
    setError('');
    setOpening(true);
    try {
      setSelected(await api.getNote(noteId));
    } catch (err) {
      setError(friendlyMessage(err));
    } finally {
      setOpening(false);
    }
  };

  const createNote = async () => {
    if (!confirmDiscard()) return;
    setError('');
    setCreating(true);
    try {
      const note = await api.createNote('Untitled', '');
      await refreshList();
      setSelected(note);
    } catch (err) {
      setError(friendlyMessage(err));
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="notes-layout">
      <aside>
        <button className="primary" onClick={() => void createNote()} disabled={creating}>
          {creating ? 'Creating…' : '+ New note'}
        </button>
        <ul className="note-list">
          {notes.map((n) => (
            <li key={n.noteId}>
              <button
                className={selected?.noteId === n.noteId ? 'selected' : ''}
                onClick={() => void openNote(n.noteId)}
                disabled={opening}
              >
                <span className="note-title">{n.title}</span>
                <span className={`badge badge-${n.role}`}>{n.role}</span>
              </button>
            </li>
          ))}
          {notes.length === 0 && (
            <li className="empty">No notes yet — click + New note to create your first.</li>
          )}
        </ul>
      </aside>
      <section>
        {error && <p className="error">{error}</p>}
        {selected ? (
          <NoteEditor
            key={selected.noteId}
            api={api}
            note={selected}
            onChanged={() => void refreshList()}
            onDeleted={() => {
              setSelected(null);
              void refreshList();
            }}
            onDirtyChange={handleDirtyChange}
          />
        ) : (
          <p className="empty">Select a note, or create one.</p>
        )}
      </section>
    </div>
  );
}

function NoteEditor({
  api,
  note,
  onChanged,
  onDeleted,
  onDirtyChange,
}: {
  api: ApiClient;
  note: Note;
  onChanged: () => void;
  onDeleted: () => void;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const [title, setTitle] = useState(note.title);
  const [content, setContent] = useState(note.content);
  const [updatedAt, setUpdatedAt] = useState(note.updatedAt);
  const [lastSaved, setLastSaved] = useState({ title: note.title, content: note.content });
  const [status, setStatus] = useState('');
  const [statusKind, setStatusKind] = useState<'idle' | 'success' | 'error'>('idle');
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [showShares, setShowShares] = useState(false);
  const [showActivity, setShowActivity] = useState(false);

  const readOnly = note.role === 'viewer';
  const isOwner = note.role === 'owner';
  const dirty = title !== lastSaved.title || content !== lastSaved.content;

  useEffect(() => {
    onDirtyChange(dirty);
  }, [dirty, onDirtyChange]);

  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const save = async () => {
    setSaving(true);
    setStatusKind('idle');
    setStatus('Saving…');
    try {
      const updated = await api.updateNote(note.noteId, { title, content, updatedAt });
      setUpdatedAt(updated.updatedAt);
      setLastSaved({ title, content });
      setStatusKind('success');
      setStatus('Saved');
      window.setTimeout(() => setStatus((s) => (s === 'Saved' ? '' : s)), 2000);
      onChanged();
    } catch (err) {
      setStatusKind('error');
      setStatus(friendlyMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!window.confirm(`Delete "${title}"? This also removes all shares.`)) return;
    setDeleting(true);
    try {
      await api.deleteNote(note.noteId);
      onDeleted();
    } catch (err) {
      setStatusKind('error');
      setStatus(friendlyMessage(err));
      setDeleting(false);
    }
  };

  return (
    <div className="editor">
      <div className="editor-bar">
        <input
          className="title-input"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          readOnly={readOnly}
          aria-label="Note title"
          aria-readonly={readOnly}
          maxLength={200}
        />
        <span className={`badge badge-${note.role}`}>{note.role}</span>
      </div>
      <textarea
        value={content}
        onChange={(e) => setContent(e.target.value)}
        readOnly={readOnly}
        aria-label="Note content"
        aria-readonly={readOnly}
        maxLength={10000}
        placeholder={readOnly ? 'Read-only — you have viewer access.' : 'Write something…'}
      />
      <div className="actions">
        {!readOnly && (
          <button aria-label="Save note" onClick={() => void save()} disabled={saving}>
            {saving ? 'Saving…' : 'Save'}
          </button>
        )}
        {isOwner && (
          <button aria-label="Toggle sharing panel" onClick={() => setShowShares((s) => !s)}>
            Sharing
          </button>
        )}
        {isOwner && (
          <button aria-label="Toggle activity panel" onClick={() => setShowActivity((s) => !s)}>
            Activity
          </button>
        )}
        {isOwner && (
          <button
            className="danger"
            aria-label="Delete note"
            onClick={() => void remove()}
            disabled={deleting}
          >
            {deleting ? 'Deleting…' : 'Delete'}
          </button>
        )}
        <span className={`status${statusKind === 'error' ? ' error' : ''}`}>{status}</span>
      </div>
      {isOwner && showShares && <SharePanel api={api} noteId={note.noteId} />}
      {isOwner && showActivity && <ActivityPanel api={api} noteId={note.noteId} />}
    </div>
  );
}

/**
 * Owner-only audit trail: who did what to this note, newest first. The UI
 * only asks — the backend enforces owner-only access; a viewer's or editor's
 * token gets a 403/404 here regardless of what the client renders.
 */
function ActivityPanel({ api, noteId }: { api: ApiClient; noteId: string }) {
  const [events, setEvents] = useState<AuditEvent[]>([]);
  const [message, setMessage] = useState('');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let live = true;
    setLoading(true);
    api
      .getAudit(noteId)
      .then((r) => live && setEvents(r.events))
      .catch((err) => live && setMessage(friendlyMessage(err)))
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [api, noteId]);

  const describe = (e: AuditEvent) => {
    const who = e.actorEmail ?? e.actorId;
    if (e.action === 'shared') return `${who} shared with ${e.targetEmail} as ${e.targetRole}`;
    if (e.action === 'unshared') return `${who} revoked ${e.targetEmail ?? e.targetUserId}`;
    return `${who} ${e.action} this note`;
  };

  return (
    <div className="activity-panel">
      <h3>Activity</h3>
      {loading ? (
        <p className="empty">Loading activity…</p>
      ) : (
        <ul>
          {events.map((e) => (
            <li key={`${e.at}-${e.action}-${e.actorId}`}>
              <span className={`badge badge-audit-${e.action}`}>{e.action}</span>
              <span className="audit-desc">{describe(e)}</span>
              <span className="audit-time">{new Date(e.at).toLocaleString()}</span>
            </li>
          ))}
          {events.length === 0 && !message && (
            <li className="empty">No activity recorded yet.</li>
          )}
        </ul>
      )}
      {message && <p className="error">{message}</p>}
    </div>
  );
}

function isValidEmail(value: string): boolean {
  if (value.length === 0 || value.length > 254 || /\s/.test(value)) return false;
  const at = value.indexOf('@');
  if (at <= 0 || at !== value.lastIndexOf('@')) return false;
  const domain = value.slice(at + 1);
  const dot = domain.lastIndexOf('.');
  return dot > 0 && dot < domain.length - 1;
}

function SharePanel({ api, noteId }: { api: ApiClient; noteId: string }) {
  const [shares, setShares] = useState<Share[]>([]);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<'viewer' | 'editor'>('viewer');
  const [message, setMessage] = useState('');
  const [messageKind, setMessageKind] = useState<'idle' | 'success' | 'error'>('idle');
  const [sharing, setSharing] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      setShares((await api.listShares(noteId)).shares);
    } catch (err) {
      setMessageKind('error');
      setMessage(friendlyMessage(err));
    }
  }, [api, noteId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const flashSuccess = (text: string) => {
    setMessageKind('success');
    setMessage(text);
    window.setTimeout(() => setMessage((m) => (m === text ? '' : m)), 2000);
  };

  const add = async () => {
    const trimmed = email.trim();
    if (!isValidEmail(trimmed)) {
      setMessageKind('error');
      setMessage('Enter a valid email address.');
      return;
    }
    setMessageKind('idle');
    setMessage('');
    setSharing(true);
    try {
      await api.putShare(noteId, trimmed, role);
      setEmail('');
      await refresh();
      flashSuccess(`Shared with ${trimmed}`);
    } catch (err) {
      setMessageKind('error');
      setMessage(friendlyMessage(err));
    } finally {
      setSharing(false);
    }
  };

  const revoke = async (userId: string, granteeEmail: string) => {
    if (!window.confirm(`Revoke access for ${granteeEmail}?`)) return;
    setMessageKind('idle');
    setMessage('');
    setRevokingId(userId);
    try {
      await api.deleteShare(noteId, userId);
      await refresh();
      flashSuccess('Access revoked');
    } catch (err) {
      setMessageKind('error');
      setMessage(friendlyMessage(err));
    } finally {
      setRevokingId(null);
    }
  };

  return (
    <div className="share-panel">
      <h3>Shared with</h3>
      <ul>
        {shares.map((s) => (
          <li key={s.userId}>
            <span>{s.email}</span>
            <span className={`badge badge-${s.role}`}>{s.role}</span>
            <button
              className="danger"
              aria-label={`Revoke access for ${s.email}`}
              onClick={() => void revoke(s.userId, s.email)}
              disabled={revokingId === s.userId}
            >
              {revokingId === s.userId ? 'Revoking…' : 'Revoke'}
            </button>
          </li>
        ))}
        {shares.length === 0 && (
          <li className="empty">Not shared yet — add someone by email below.</li>
        )}
      </ul>
      <div className="share-form">
        <label className="sr-only" htmlFor="share-email">
          Email to share with
        </label>
        <input
          id="share-email"
          type="email"
          placeholder="user@example.com"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
        <label className="sr-only" htmlFor="share-role">
          Role to grant
        </label>
        <select
          id="share-role"
          value={role}
          onChange={(e) => setRole(e.target.value as 'viewer' | 'editor')}
        >
          <option value="viewer">viewer</option>
          <option value="editor">editor</option>
        </select>
        <button onClick={() => void add()} disabled={!email.trim() || sharing}>
          {sharing ? 'Sharing…' : 'Share'}
        </button>
      </div>
      {message && <p className={messageKind === 'success' ? 'success' : 'error'}>{message}</p>}
    </div>
  );
}
