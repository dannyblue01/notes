/**
 * Brute-force lockout demo — an authorized test against our own Cognito
 * user pool, for the Phase 4 demo.
 *
 * Creates a throwaway user, fires repeated wrong-password sign-ins, and
 * shows Cognito's built-in protection kick in: after a handful of failures
 * the pool starts answering "Password attempts exceeded" — and keeps doing
 * so even for the CORRECT password, proving the account is temporarily
 * locked, not just rejecting bad guesses. The lockout window then grows
 * with continued abuse (exponential backoff inside Cognito).
 *
 * Layering note: this guards the identity layer; API Gateway stage
 * throttling separately caps request volume on the API itself.
 *
 * Usage: node scripts/brute-force-demo.mjs   (needs AWS credentials + deployed stacks)
 */
import { randomBytes } from 'node:crypto';
import {
  AdminCreateUserCommand,
  AdminDeleteUserCommand,
  AdminInitiateAuthCommand,
  AdminSetUserPasswordCommand,
  CognitoIdentityProviderClient,
} from '@aws-sdk/client-cognito-identity-provider';
import { loadConfig } from './lib/params.mjs';

const REGION = 'us-east-1';
const ATTEMPTS = 10;
const cognito = new CognitoIdentityProviderClient({ region: REGION });

async function tryLogin(userPoolId, clientId, email, password) {
  try {
    const res = await cognito.send(
      new AdminInitiateAuthCommand({
        UserPoolId: userPoolId,
        ClientId: clientId,
        AuthFlow: 'ADMIN_USER_PASSWORD_AUTH',
        AuthParameters: { USERNAME: email, PASSWORD: password },
      }),
    );
    // With MFA required, a correct password yields a challenge, not tokens —
    // for this demo, reaching the challenge means the password was accepted.
    return { ok: true, detail: `accepted (challenge: ${res.ChallengeName ?? 'none'})` };
  } catch (err) {
    return { ok: false, detail: `${err.name}: ${err.message}` };
  }
}

async function main() {
  const config = await loadConfig(REGION);
  const userPoolId = config['user-pool-id'];
  const clientId = config['test-client-id'];

  const run = randomBytes(4).toString('hex');
  const email = `bruteforce-victim-${run}@example.com`;
  const password = `Aa1!${randomBytes(12).toString('base64url')}`;

  console.log(`Creating throwaway user ${email}\n`);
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

  let lockedOut = false;
  try {
    await cognito.send(
      new AdminSetUserPasswordCommand({
        UserPoolId: userPoolId,
        Username: email,
        Password: password,
        Permanent: true,
      }),
    );

    console.log(`Attacking with wrong passwords (${ATTEMPTS} attempts):`);
    for (let i = 1; i <= ATTEMPTS; i++) {
      const r = await tryLogin(userPoolId, clientId, email, `Wrong-guess-${i}!`);
      console.log(`  attempt ${String(i).padStart(2)}: ${r.detail}`);
      if (r.detail.includes('Password attempts exceeded')) {
        lockedOut = true;
        break;
      }
    }

    console.log('\nNow trying the CORRECT password while locked out:');
    const r = await tryLogin(userPoolId, clientId, email, password);
    console.log(`  ${r.detail}`);

    if (lockedOut && !r.ok) {
      console.log(
        '\n✅ Lockout demonstrated: repeated failures locked the account, and even',
      );
      console.log('   the right password is rejected until the lockout window expires.');
    } else if (!lockedOut) {
      console.log('\n❌ Never saw "Password attempts exceeded" — lockout not observed.');
    } else {
      console.log('\n❌ Correct password was accepted during expected lockout window.');
    }
  } finally {
    await cognito
      .send(new AdminDeleteUserCommand({ UserPoolId: userPoolId, Username: email }))
      .catch(() => {});
    console.log(`\nCleaned up ${email}`);
  }

  if (!lockedOut) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
