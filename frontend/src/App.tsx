import { useAuth } from 'react-oidc-context';
import type { AppConfig } from './config';
import { NotesPage } from './NotesPage';

export function App({ config }: { config: AppConfig }) {
  const auth = useAuth();

  if (auth.isLoading) {
    return <main className="center">Loading session…</main>;
  }
  if (auth.error) {
    return (
      <main className="center">
        <p className="error">Couldn't sign you in. Please try again.</p>
        <button className="primary" onClick={() => void auth.signinRedirect()}>
          Sign in
        </button>
      </main>
    );
  }

  if (!auth.isAuthenticated) {
    return (
      <main className="center">
        <h1>Secure Notes</h1>
        <p>Private notes with per-user sharing. Sign in to continue.</p>
        <button className="primary" onClick={() => void auth.signinRedirect()}>
          Sign in
        </button>
      </main>
    );
  }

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
    <>
      <header>
        <h1>Secure Notes</h1>
        <div>
          <span className="user-email">{auth.user?.profile.email}</span>
          <button onClick={() => void signOut()}>Sign out</button>
        </div>
      </header>
      <NotesPage config={config} />
    </>
  );
}
