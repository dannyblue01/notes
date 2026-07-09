import { useCallback, useEffect, useMemo, useState } from 'react';
import { useAuth } from 'react-oidc-context';
import { ApiClient, AuditEvent, Note, NoteSummary, Share } from './api';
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

  const refreshList = useCallback(async () => {
    try {
      const { notes } = await api.listNotes();
      setNotes(notes.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)));
    } catch (err) {
      setError(String(err));
    }
  }, [api]);

  useEffect(() => {
    void refreshList();
  }, [refreshList]);

  const openNote = async (noteId: string) => {
    setError('');
    try {
      setSelected(await api.getNote(noteId));
    } catch (err) {
      setError(String(err));
    }
  };

  const createNote = async () => {
    setError('');
    try {
      const note = await api.createNote('Untitled', '');
      await refreshList();
      setSelected(note);
    } catch (err) {
      setError(String(err));
    }
  };

  return (
    <div className="notes-layout">
      <aside>
        <button className="primary" onClick={() => void createNote()}>
          + New note
        </button>
        <ul className="note-list">
          {notes.map((n) => (
            <li key={n.noteId}>
              <button
                className={selected?.noteId === n.noteId ? 'selected' : ''}
                onClick={() => void openNote(n.noteId)}
              >
                <span className="note-title">{n.title}</span>
                <span className={`badge badge-${n.role}`}>{n.role}</span>
              </button>
            </li>
          ))}
          {notes.length === 0 && <li className="empty">No notes yet</li>}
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
}: {
  api: ApiClient;
  note: Note;
  onChanged: () => void;
  onDeleted: () => void;
}) {
  const [title, setTitle] = useState(note.title);
  const [content, setContent] = useState(note.content);
  const [status, setStatus] = useState('');
  const [showShares, setShowShares] = useState(false);
  const [showActivity, setShowActivity] = useState(false);

  const readOnly = note.role === 'viewer';
  const isOwner = note.role === 'owner';

  const save = async () => {
    setStatus('Saving…');
    try {
      await api.updateNote(note.noteId, { title, content });
      setStatus('Saved');
      onChanged();
    } catch (err) {
      setStatus(String(err));
    }
  };

  const remove = async () => {
    if (!window.confirm(`Delete "${title}"? This also removes all shares.`)) return;
    try {
      await api.deleteNote(note.noteId);
      onDeleted();
    } catch (err) {
      setStatus(String(err));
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
          maxLength={200}
        />
        <span className={`badge badge-${note.role}`}>{note.role}</span>
      </div>
      <textarea
        value={content}
        onChange={(e) => setContent(e.target.value)}
        readOnly={readOnly}
        maxLength={10000}
        placeholder={readOnly ? 'Read-only — you have viewer access.' : 'Write something…'}
      />
      <div className="actions">
        {!readOnly && <button onClick={() => void save()}>Save</button>}
        {isOwner && <button onClick={() => setShowShares((s) => !s)}>Sharing</button>}
        {isOwner && <button onClick={() => setShowActivity((s) => !s)}>Activity</button>}
        {isOwner && (
          <button className="danger" onClick={() => void remove()}>
            Delete
          </button>
        )}
        <span className="status">{status}</span>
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

  useEffect(() => {
    let live = true;
    api
      .getAudit(noteId)
      .then((r) => live && setEvents(r.events))
      .catch((err) => live && setMessage(String(err)));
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
      <ul>
        {events.map((e) => (
          <li key={`${e.at}-${e.action}-${e.actorId}`}>
            <span className={`badge badge-audit-${e.action}`}>{e.action}</span>
            <span className="audit-desc">{describe(e)}</span>
            <span className="audit-time">{new Date(e.at).toLocaleString()}</span>
          </li>
        ))}
        {events.length === 0 && !message && <li className="empty">No activity yet.</li>}
      </ul>
      {message && <p className="error">{message}</p>}
    </div>
  );
}

function SharePanel({ api, noteId }: { api: ApiClient; noteId: string }) {
  const [shares, setShares] = useState<Share[]>([]);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<'viewer' | 'editor'>('viewer');
  const [message, setMessage] = useState('');

  const refresh = useCallback(async () => {
    try {
      setShares((await api.listShares(noteId)).shares);
    } catch (err) {
      setMessage(String(err));
    }
  }, [api, noteId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const add = async () => {
    setMessage('');
    try {
      await api.putShare(noteId, email.trim(), role);
      setEmail('');
      await refresh();
    } catch (err) {
      setMessage(String(err));
    }
  };

  const revoke = async (userId: string) => {
    setMessage('');
    try {
      await api.deleteShare(noteId, userId);
      await refresh();
    } catch (err) {
      setMessage(String(err));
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
            <button className="danger" onClick={() => void revoke(s.userId)}>
              Revoke
            </button>
          </li>
        ))}
        {shares.length === 0 && <li className="empty">Not shared with anyone.</li>}
      </ul>
      <div className="share-form">
        <input
          type="email"
          placeholder="user@example.com"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
        <select value={role} onChange={(e) => setRole(e.target.value as 'viewer' | 'editor')}>
          <option value="viewer">viewer</option>
          <option value="editor">editor</option>
        </select>
        <button onClick={() => void add()} disabled={!email.trim()}>
          Share
        </button>
      </div>
      {message && <p className="error">{message}</p>}
    </div>
  );
}
