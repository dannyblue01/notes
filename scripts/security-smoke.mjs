/**
 * Security smoke test — exercises the deployed API as two real Cognito users
 * and verifies the authorization boundaries hold:
 *
 *   - unauthenticated requests are rejected
 *   - sign-in requires TOTP MFA (the script enrolls and computes real codes)
 *   - users can CRUD their own notes
 *   - users CANNOT read/update/delete someone else's note (IDOR), and the
 *     API doesn't even reveal whether the note exists
 *   - malformed input is rejected with 400, not a 500
 *   - the owner-only audit trail records who did what
 *
 * Test users authenticate through a dedicated no-OAuth app client whose
 * ADMIN_USER_PASSWORD_AUTH flow requires IAM credentials to call — the same
 * credentials this script (and only an operator) already has. Deployment
 * config comes from SSM Parameter Store (/secure-notes/*).
 *
 * Usage: node scripts/security-smoke.mjs   (needs AWS credentials + deployed stacks)
 */
import { randomBytes, randomUUID } from 'node:crypto';
import {
  AdminCreateUserCommand,
  AdminDeleteUserCommand,
  AdminInitiateAuthCommand,
  AdminRespondToAuthChallengeCommand,
  AdminSetUserPasswordCommand,
  AssociateSoftwareTokenCommand,
  CognitoIdentityProviderClient,
  VerifySoftwareTokenCommand,
} from '@aws-sdk/client-cognito-identity-provider';
import { loadConfig } from './lib/params.mjs';
import { totp } from './lib/totp.mjs';

const REGION = 'us-east-1';
const cognito = new CognitoIdentityProviderClient({ region: REGION });

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok, detail });
  console.log(`${ok ? '  ✅' : '  ❌'} ${name}${detail ? ` — ${detail}` : ''}`);
}

async function createUser(userPoolId, email, password) {
  await cognito.send(
    new AdminCreateUserCommand({
      UserPoolId: userPoolId,
      Username: email,
      MessageAction: 'SUPPRESS',
      UserAttributes: [
        { Name: 'email', Value: email },
        { Name: 'email_verified', Value: 'true' },
      ],
    }),
  );
  await cognito.send(
    new AdminSetUserPasswordCommand({
      UserPoolId: userPoolId,
      Username: email,
      Password: password,
      Permanent: true,
    }),
  );
}

/**
 * Signs in, completing MFA enrollment on the way: the pool requires TOTP, so
 * a fresh user's first sign-in returns an MFA_SETUP challenge. We do exactly
 * what an authenticator app does — take the secret, compute the RFC 6238
 * code, verify it — then finish the challenge for the tokens.
 */
let mfaSetupChallenges = 0;
async function login(userPoolId, clientId, email, password) {
  const res = await cognito.send(
    new AdminInitiateAuthCommand({
      UserPoolId: userPoolId,
      ClientId: clientId,
      AuthFlow: 'ADMIN_USER_PASSWORD_AUTH',
      AuthParameters: { USERNAME: email, PASSWORD: password },
    }),
  );
  if (!res.ChallengeName) {
    return res.AuthenticationResult.IdToken;
  }
  if (res.ChallengeName !== 'MFA_SETUP') {
    throw new Error(`Unexpected auth challenge: ${res.ChallengeName}`);
  }
  mfaSetupChallenges += 1;

  const assoc = await cognito.send(new AssociateSoftwareTokenCommand({ Session: res.Session }));
  const verify = await cognito.send(
    new VerifySoftwareTokenCommand({
      Session: assoc.Session,
      UserCode: totp(assoc.SecretCode),
    }),
  );
  if (verify.Status !== 'SUCCEEDED') {
    throw new Error(`TOTP verification failed: ${verify.Status}`);
  }
  const final = await cognito.send(
    new AdminRespondToAuthChallengeCommand({
      UserPoolId: userPoolId,
      ClientId: clientId,
      ChallengeName: 'MFA_SETUP',
      Session: verify.Session,
      ChallengeResponses: { USERNAME: email },
    }),
  );
  return final.AuthenticationResult.IdToken;
}

async function api(apiUrl, method, path, { token, body } = {}) {
  const res = await fetch(`${apiUrl}${path}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  let json;
  try {
    json = await res.json();
  } catch {
    json = undefined;
  }
  return { status: res.status, json };
}

async function main() {
  const config = await loadConfig(REGION);
  const UserPoolId = config['user-pool-id'];
  const TestClientId = config['test-client-id'];
  const apiUrl = config['api-url'];
  console.log(`Target: ${apiUrl} (config from SSM /secure-notes/*)\n`);

  const run = randomBytes(4).toString('hex');
  const alice = { email: `smoke-alice-${run}@example.com`, password: `Aa1!${randomBytes(12).toString('base64url')}` };
  const bob = { email: `smoke-bob-${run}@example.com`, password: `Aa1!${randomBytes(12).toString('base64url')}` };

  try {
    await createUser(UserPoolId, alice.email, alice.password);
    await createUser(UserPoolId, bob.email, bob.password);
    const aliceToken = await login(UserPoolId, TestClientId, alice.email, alice.password);
    const bobToken = await login(UserPoolId, TestClientId, bob.email, bob.password);

    console.log('MFA enforcement');
    check(
      'fresh sign-ins were forced through TOTP enrollment (MFA_SETUP)',
      mfaSetupChallenges === 2,
      `${mfaSetupChallenges}/2 challenges`,
    );

    console.log('\nAuthentication boundary');
    let r = await api(apiUrl, 'GET', 'notes');
    check('GET /notes without a token is rejected', r.status === 401, `got ${r.status}`);
    r = await api(apiUrl, 'GET', 'notes', { token: 'not.a.jwt' });
    check('GET /notes with a forged token is rejected', r.status === 401, `got ${r.status}`);

    console.log('\nOwner CRUD');
    r = await api(apiUrl, 'POST', 'notes', { token: aliceToken, body: { title: 'Alice secret plan', content: 'step 1: profit' } });
    check('owner can create a note (201)', r.status === 201, `got ${r.status}`);
    const noteId = r.json?.noteId;

    r = await api(apiUrl, 'GET', 'notes', { token: aliceToken });
    check('owner sees the note in their list', r.status === 200 && r.json.notes.some((n) => n.noteId === noteId));

    r = await api(apiUrl, 'GET', `notes/${noteId}`, { token: aliceToken });
    check('owner can read the note (200)', r.status === 200 && r.json.content === 'step 1: profit');

    console.log('\nIDOR: Bob attacks Alice’s note');
    r = await api(apiUrl, 'GET', `notes/${noteId}`, { token: bobToken });
    check('other user cannot read it (404, existence hidden)', r.status === 404, `got ${r.status}`);
    r = await api(apiUrl, 'PUT', `notes/${noteId}`, { token: bobToken, body: { title: 'pwned' } });
    check('other user cannot update it (404)', r.status === 404, `got ${r.status}`);
    r = await api(apiUrl, 'DELETE', `notes/${noteId}`, { token: bobToken });
    check('other user cannot delete it (404)', r.status === 404, `got ${r.status}`);
    r = await api(apiUrl, 'GET', 'notes', { token: bobToken });
    check('other user’s list stays empty', r.status === 200 && r.json.notes.length === 0);
    r = await api(apiUrl, 'GET', `notes/${randomUUID()}`, { token: bobToken });
    check('nonexistent note looks identical to forbidden one (404)', r.status === 404, `got ${r.status}`);

    console.log('\nInput validation');
    r = await api(apiUrl, 'POST', 'notes', { token: aliceToken, body: { content: 'no title' } });
    check('missing title rejected (400)', r.status === 400, `got ${r.status}`);
    r = await api(apiUrl, 'POST', 'notes', { token: aliceToken, body: { title: 'x', content: 'y'.repeat(20_000) } });
    check('oversized content rejected (400)', r.status === 400, `got ${r.status}`);
    r = await api(apiUrl, 'POST', 'notes', { token: aliceToken, body: { title: 'x', ownerId: 'someone-else' } });
    check('unknown/forged fields rejected (400)', r.status === 400, `got ${r.status}`);
    r = await api(apiUrl, 'GET', 'notes/not-a-uuid', { token: aliceToken });
    check('malformed note id rejected (400)', r.status === 400, `got ${r.status}`);

    console.log('\nOwner update/delete');
    r = await api(apiUrl, 'PUT', `notes/${noteId}`, { token: aliceToken, body: { title: 'Alice v2' } });
    check('owner can update (200)', r.status === 200 && r.json.title === 'Alice v2');
    r = await api(apiUrl, 'DELETE', `notes/${noteId}`, { token: aliceToken });
    check('owner can delete (204)', r.status === 204, `got ${r.status}`);
    r = await api(apiUrl, 'GET', `notes/${noteId}`, { token: aliceToken });
    check('deleted note is gone (404)', r.status === 404, `got ${r.status}`);

    console.log('\nSharing: the access-control matrix');
    r = await api(apiUrl, 'POST', 'notes', { token: aliceToken, body: { title: 'Shared plan', content: 'v1' } });
    const sharedId = r.json?.noteId;

    r = await api(apiUrl, 'PUT', `notes/${sharedId}/shares`, { token: aliceToken, body: { email: bob.email, role: 'viewer' } });
    check('owner can grant viewer access (200)', r.status === 200, `got ${r.status}`);
    const bobUserId = r.json?.userId;

    r = await api(apiUrl, 'GET', `notes/${sharedId}`, { token: bobToken });
    check('viewer can read the shared note (200, role=viewer)', r.status === 200 && r.json.role === 'viewer');
    r = await api(apiUrl, 'GET', 'notes', { token: bobToken });
    check('shared note appears in viewer’s list', r.status === 200 && r.json.notes.some((n) => n.noteId === sharedId && n.role === 'viewer'));

    r = await api(apiUrl, 'PUT', `notes/${sharedId}`, { token: bobToken, body: { content: 'defaced' } });
    check('viewer cannot edit (403 — existence already known)', r.status === 403, `got ${r.status}`);
    r = await api(apiUrl, 'DELETE', `notes/${sharedId}`, { token: bobToken });
    check('viewer cannot delete (403)', r.status === 403, `got ${r.status}`);
    r = await api(apiUrl, 'PUT', `notes/${sharedId}/shares`, { token: bobToken, body: { email: alice.email, role: 'editor' } });
    check('viewer cannot grant shares (403)', r.status === 403, `got ${r.status}`);

    r = await api(apiUrl, 'PUT', `notes/${sharedId}/shares`, { token: aliceToken, body: { email: bob.email, role: 'editor' } });
    check('owner can upgrade viewer → editor (200)', r.status === 200, `got ${r.status}`);
    r = await api(apiUrl, 'PUT', `notes/${sharedId}`, { token: bobToken, body: { content: 'edited by bob' } });
    check('editor can edit (200)', r.status === 200, `got ${r.status}`);
    r = await api(apiUrl, 'DELETE', `notes/${sharedId}`, { token: bobToken });
    check('editor still cannot delete (403)', r.status === 403, `got ${r.status}`);
    r = await api(apiUrl, 'PUT', `notes/${sharedId}/shares`, { token: bobToken, body: { email: bob.email, role: 'editor' } });
    check('editor cannot grant shares — no privilege escalation (403)', r.status === 403, `got ${r.status}`);
    r = await api(apiUrl, 'GET', `notes/${sharedId}/shares`, { token: bobToken });
    check('editor cannot list who else has access (403)', r.status === 403, `got ${r.status}`);
    r = await api(apiUrl, 'GET', `notes/${sharedId}/audit`, { token: bobToken });
    check('editor cannot read the audit trail — owner-only (403)', r.status === 403, `got ${r.status}`);

    r = await api(apiUrl, 'GET', `notes/${sharedId}/shares`, { token: aliceToken });
    check('owner sees the share list', r.status === 200 && r.json.shares.some((s) => s.userId === bobUserId && s.role === 'editor'));

    console.log('\nSharing: input hardening');
    r = await api(apiUrl, 'PUT', `notes/${sharedId}/shares`, { token: aliceToken, body: { email: `ghost-${run}@example.com`, role: 'viewer' } });
    check('sharing with unknown email fails (404)', r.status === 404, `got ${r.status}`);
    r = await api(apiUrl, 'PUT', `notes/${sharedId}/shares`, { token: aliceToken, body: { email: alice.email, role: 'viewer' } });
    check('sharing with yourself rejected (400)', r.status === 400, `got ${r.status}`);
    r = await api(apiUrl, 'PUT', `notes/${sharedId}/shares`, { token: aliceToken, body: { email: bob.email, role: 'admin' } });
    check('invalid role rejected (400)', r.status === 400, `got ${r.status}`);

    console.log('\nRevocation');
    r = await api(apiUrl, 'DELETE', `notes/${sharedId}/shares/${bobUserId}`, { token: aliceToken });
    check('owner can revoke (204)', r.status === 204, `got ${r.status}`);
    r = await api(apiUrl, 'GET', `notes/${sharedId}`, { token: bobToken });
    check('revoked user loses access immediately (404)', r.status === 404, `got ${r.status}`);

    console.log('\nAudit trail (owner-only, append-only)');
    r = await api(apiUrl, 'GET', `notes/${sharedId}/audit`, { token: aliceToken });
    check('owner can read the audit trail (200)', r.status === 200, `got ${r.status}`);
    const events = r.json?.events ?? [];
    const actions = new Set(events.map((e) => e.action));
    check(
      'trail records created / shared / viewed / unshared',
      ['created', 'shared', 'viewed', 'unshared'].every((a) => actions.has(a)),
      `saw: ${[...actions].join(', ')}`,
    );
    check(
      "the grantee's view is attributed to the grantee",
      events.some((e) => e.action === 'viewed' && e.actorEmail === bob.email),
    );
    check(
      'share events record who was granted what',
      events.some((e) => e.action === 'shared' && e.targetEmail === bob.email && e.targetRole === 'viewer'),
    );
    r = await api(apiUrl, 'GET', `notes/${sharedId}/audit`, { token: bobToken });
    check('revoked user cannot read the trail (404)', r.status === 404, `got ${r.status}`);

    r = await api(apiUrl, 'DELETE', `notes/${sharedId}`, { token: aliceToken });
    check('cleanup: owner deletes shared note (204)', r.status === 204, `got ${r.status}`);
  } finally {
    for (const u of [alice, bob]) {
      await cognito
        .send(new AdminDeleteUserCommand({ UserPoolId, Username: u.email }))
        .catch(() => {});
    }
  }

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  if (failed.length > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
