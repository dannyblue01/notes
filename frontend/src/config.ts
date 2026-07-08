/**
 * Runtime configuration, fetched from /config.json.
 *
 * In the cloud this file is generated at deploy time by the
 * FrontendDeployStack; for local dev, copy the deployed stack outputs into
 * frontend/public/config.json (gitignored). None of these values are secrets
 * — they are public identifiers any browser user can see.
 */
export interface AppConfig {
  authority: string;
  clientId: string;
  cognitoDomain: string;
  apiUrl: string;
}

export async function loadConfig(): Promise<AppConfig> {
  const res = await fetch('/config.json');
  if (!res.ok) {
    throw new Error(
      'config.json not found — for local dev, create frontend/public/config.json from the deployed stack outputs (see README).',
    );
  }
  return res.json();
}
