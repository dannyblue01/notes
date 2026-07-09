import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { AuthProvider } from 'react-oidc-context';
import { App } from './App';
import { loadConfig } from './config';
import './styles.css';

async function bootstrap() {
  const root = createRoot(document.getElementById('root')!);
  try {
    const config = await loadConfig();
    root.render(
      <StrictMode>
        <AuthProvider
          authority={config.authority}
          client_id={config.clientId}
          redirect_uri={`${window.location.origin}/`}
          response_type="code"
          scope="openid email profile"
          // Drop ?code=...&state=... from the URL after the OIDC redirect so
          // tokens/codes never linger in history or get re-processed on reload.
          onSigninCallback={() => {
            window.history.replaceState({}, '', window.location.pathname);
          }}
        >
          <App config={config} />
        </AuthProvider>
      </StrictMode>,
    );
  } catch (err) {
    root.render(
      <main className="center">
        <h1>Couldn't start the app</h1>
        <p>
          Configuration failed to load. If you're running locally, make sure{' '}
          <code>frontend/public/config.json</code> exists (see README).
        </p>
        <details>
          <summary>Details</summary>
          <pre className="error">{String(err)}</pre>
        </details>
      </main>,
    );
  }
}

void bootstrap();
