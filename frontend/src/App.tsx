import { useState } from 'react';
import { useAuth } from 'react-oidc-context';
import type { AppConfig } from './config';

export function App({ config }: { config: AppConfig }) {
  const auth = useAuth();
  const [meResult, setMeResult] = useState<string>('');

  if (auth.isLoading) {
    return <main>Loading session…</main>;
  }
  if (auth.error) {
    return <main className="error">Auth error: {auth.error.message}</main>;
  }

  if (!auth.isAuthenticated) {
    return (
      <main>
        <h1>Secure Notes</h1>
        <p>Private notes with per-user sharing. Sign in to continue.</p>
        <button onClick={() => void auth.signinRedirect()}>Sign in</button>
      </main>
    );
  }

  const callMe = async () => {
    setMeResult('…');
    try {
      const res = await fetch(`${config.apiUrl}me`, {
        headers: { Authorization: `Bearer ${auth.user?.id_token}` },
      });
      setMeResult(`HTTP ${res.status}\n${JSON.stringify(await res.json(), null, 2)}`);
    } catch (err) {
      setMeResult(String(err));
    }
  };

  const signOut = async () => {
    // Clear the local session, then end the Cognito hosted-UI session too —
    // otherwise the next "Sign in" silently logs straight back in.
    await auth.removeUser();
    const logoutUrl = new URL(`${config.cognitoDomain}/logout`);
    logoutUrl.searchParams.set('client_id', config.clientId);
    logoutUrl.searchParams.set('logout_uri', `${window.location.origin}/`);
    window.location.assign(logoutUrl.toString());
  };

  return (
    <main>
      <h1>Secure Notes</h1>
      <p>
        Signed in as <strong>{auth.user?.profile.email}</strong>
      </p>
      <div className="actions">
        <button onClick={() => void callMe()}>Call GET /me</button>
        <button onClick={() => void signOut()}>Sign out</button>
      </div>
      {meResult && <pre>{meResult}</pre>}
    </main>
  );
}
