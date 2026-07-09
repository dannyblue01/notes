# Secure Notes

Private notes with per-user sharing (viewer/editor/owner), built end-to-end
on AWS as a security-engineering portfolio project. Status: complete
(Phases 0–5). This README is written as a security document that happens to
have a run guide, not the reverse — the full architecture and phase-by-phase
build history are in [secure-notes-app-plan.md](secure-notes-app-plan.md).

<!--
TODO: record and commit docs/demo.gif — a ~30s clip of: sign in with MFA
→ create a note → share it as viewer → viewer's token gets 403 trying to
edit → owner opens the audit trail and sees exactly who did what.
-->

![demo](docs/demo.gif)

## Architecture

```
                        ┌─────────────────────────────────────────────┐
                        │                   Browser                   │
                        │         React SPA (Vite, TypeScript)        │
                        └──────┬──────────────────────────┬───────────┘
                        HTTPS  │                          │  HTTPS (TLS 1.2+)
                               ▼                          ▼
                  ┌────────────────────┐      ┌─────────────────────────┐
                  │     CloudFront     │      │       Cognito           │
                  │  (default domain,  │      │  User Pool + app client │
                  │   HTTPS enforced)  │      │  - email sign-up        │
                  └─────────┬──────────┘      │  - TOTP MFA (required)  │
                            │ OAC             │  - lockout on brute     │
                            ▼                 │    force attempts       │
                  ┌────────────────────┐      └───────────┬─────────────┘
                  │  S3 (private       │                  │ issues JWTs
                  │  bucket, static    │                  │ (ID + access)
                  │  site, SSE-S3)     │                  ▼
                  └────────────────────┘      ┌─────────────────────────┐
                                              │  API Gateway (REST)     │
                          Bearer JWT ───────► │  - Cognito authorizer   │
                          on every request    │  - request validation   │
                                              │  - throttling (rate     │
                                              │    limits per stage)    │
                                              └──┬───────┬───────┬──────┘
                                                 │       │       │
                            one IAM role EACH ── ▼       ▼       ▼
                                          ┌────────┐ ┌────────┐ ┌────────┐
                                          │ notes  │ │ shares │ │ audit  │
                                          │ Lambda │ │ Lambda │ │ Lambda │
                                          │ (CRUD) │ │ (grant/│ │ (read  │
                                          │        │ │ revoke)│ │  own)  │
                                          └───┬────┘ └───┬────┘ └───┬────┘
                                              │          │          │
                 every handler: validate ──►  ▼          ▼          ▼
                 input → authorize against ┌──────────────────────────────┐
                 DB record → act → write   │          DynamoDB            │
                 audit event               │  notes-table (single-table)  │
                                           │  audit-table (append-only)   │
                                           │  encryption at rest (KMS)    │
                                           └──────────────────────────────┘

   Trust boundaries:  Browser | edge (CloudFront) | API (Cognito authorizer)
   | data (per-Lambda IAM). Cross-cutting: CloudTrail (control-plane audit)
   · CloudWatch Logs (structured app logs, ids only) · SSM Parameter Store
   (config, no secrets in code) · all infra defined in CDK (TypeScript)
```

- `SecureNotes-Foundation` — multi-region CloudTrail (90-day retention) and a
  monthly AWS Budget with email alerts.
- `SecureNotes-Auth` — Cognito User Pool: email sign-up, 12+ char passwords,
  **required** TOTP MFA, hosted login with Authorization Code + PKCE,
  user-enumeration protection, a separate IAM-only client for automated
  testing.
- `SecureNotes-Data` — DynamoDB single-table (notes + shares + a GSI for
  per-user listing) plus a separate **append-only audit table**, both
  KMS-encrypted at rest; the notes table also has point-in-time recovery.
  Non-secret config is published to SSM Parameter Store under
  `/secure-notes/*`.
- `SecureNotes-Api` — API Gateway + five Lambdas, each with its own
  disjoint IAM role (see "Least-privilege IAM" below), behind the Cognito
  JWT authorizer on every route except `/hello`. Stage-level throttling
  (rate 10/s, burst 20).
- `SecureNotes-Hosting` / `SecureNotes-FrontendDeploy` — private S3 bucket
  behind CloudFront (Origin Access Control) serving the SPA plus a
  generated runtime `config.json`.

## Threat model

Primary attacker: another authenticated user trying to read or modify data
they don't own (IDOR / privilege escalation) — the whole point of the app is
selective per-note sharing, so that's the threat that matters most. Also
considered: unauthenticated/forged-token requests, credential stuffing, and
a stolen token. The full one-page STRIDE-lite writeup — assets, attacker
profiles, and the top six threats mapped to mitigations — is in
[THREAT-MODEL.md](THREAT-MODEL.md).

## Security decisions and why

### Authorization on every request, server-side

Every handler that touches a note runs through one gate,
[`authorize(userId, noteId, requiredRole)`](backend/src/lib/authz.ts): it
resolves the caller's role from the database (owner via `ownerId`,
viewer/editor via a share record), then enforces it — **no access → 404**
(hides whether the note exists at all), **insufficient role → 403**. The UI
never gets a vote: `npm run smoke` proves this live by calling the API
directly as a viewer and getting a 403 on `PUT /notes/{id}`, the same as
`curl` would.

### Least-privilege IAM — one role per Lambda

Each of the five Lambdas gets its own IAM role, scoped to exactly the
actions and resources its job requires:

- **NotesReadFn** — `GetItem`/`Query`/`BatchGetItem` on the notes table only;
  cannot modify a note.
- **NotesWriteFn** — full CRUD (`GetItem`/`Query`/`PutItem`/`UpdateItem`/`DeleteItem`)
  on the notes table.
- **SharesFn** — `GetItem`/`Query`/`PutItem`/`DeleteItem` on the notes table
  (no `UpdateItem`), plus the *only* grant of `cognito-idp:ListUsers`
  (scoped to this user pool's ARN), for email→user lookup on share.
- **AuditFn** — `Query` only on the audit table, `GetItem` only on the notes
  table (to resolve ownership) — it cannot write anywhere.

All three writer roles (NotesReadFn, NotesWriteFn, SharesFn) hold `PutItem`
only on the audit table. None of the five roles can ever `Scan` anything.
NotesReadFn's actual policy, generated by CDK from those grants:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": ["dynamodb:GetItem", "dynamodb:Query", "dynamodb:BatchGetItem"],
      "Resource": [
        "arn:aws:dynamodb:us-east-1:<account>:table/<NotesTable>",
        "arn:aws:dynamodb:us-east-1:<account>:table/<NotesTable>/index/*"
      ]
    },
    {
      "Effect": "Allow",
      "Action": "dynamodb:PutItem",
      "Resource": "arn:aws:dynamodb:us-east-1:<account>:table/<AuditTable>"
    }
  ]
}
```

### Why PKCE + in-memory tokens

The SPA is a public OAuth client (no client secret — it can't keep one) using
Authorization Code + PKCE via `react-oidc-context`, never hand-rolled token
handling. Tokens live in memory for the life of the tab, not `localStorage`,
so they don't survive a reload and aren't reachable by an XSS payload that
outlives the session. ID/access tokens are valid 60 minutes, refresh tokens
12 hours.

### Append-only audit design (non-repudiation)

Every mutating, sharing, and *viewing* action appends one event
(`PK=NOTE#<id>`, `SK=<timestamp>#<eventId>`) recording actor, action, and
target. This is enforced by **IAM, not code**: no Lambda role anywhere holds
`UpdateItem` or `DeleteItem` on the audit table — a compromise of the
application code still can't rewrite history. `GET /notes/{id}/audit`
exposes the trail to the note's **owner only**; grantees can't read it, and
the audit-reading Lambda can't write anything at all.

### Required MFA + layered rate limiting

12+ character passwords and **required** TOTP MFA (the Cognito hosted UI
drives enrollment — no hand-rolled MFA screen). Rate limiting is layered,
not hand-rolled: Cognito's built-in temporary lockout on repeated failed
sign-ins (identity layer) plus API Gateway stage throttling of 10 req/s,
burst 20 (API layer). `npm run brute-force-demo` proves the lockout live —
it fires repeated wrong-password attempts until Cognito locks the account,
then shows the *correct* password also getting rejected.

### Where are the secrets? (there deliberately aren't any)

This architecture has almost no secrets by design: the Cognito client is
public + PKCE, and DynamoDB access is IAM-role-based rather than
password-based. SSM Parameter Store holds non-secret environment config
(user pool ID, table names, API URL) under `/secure-notes/*` — there's
nothing in Secrets Manager because the best secret is one that doesn't
exist.

## What we deliberately did NOT build

- **WAF** — real monthly cost, marginal demo value at this scale.
- **Customer-managed KMS keys** — AWS-managed KMS already covers encryption
  at rest; a customer key adds cost and rotation overhead with no
  additional demo value here.
- **Real-time collaborative editing** — a different project; notes use
  optimistic concurrency (see below) instead.
- **Public / anonymous share links** — every grantee is an authenticated,
  identified Cognito user; anonymous links would widen the attack surface
  for no product requirement.
- **Cognito advanced-security (Plus) tier** — real monthly cost; the
  built-in lockout + MFA + API throttling already cover the brute-force
  story for v1.

## What I'd do next

- Per-user KMS encryption context, so a compromised table doesn't decrypt
  uniformly across users.
- Security alerting on anomalous access patterns (e.g. one identity reading
  an unusual number of distinct notes in a short window).
- CI with `cdk-nag` / IAM policy linting, so overly broad permissions fail
  a build instead of a review.
- Frontend unit/component tests (vitest + testing-library) — today the only
  automated coverage is the live `npm run smoke` security test.
- Transactional audit writes (currently best-effort *after* the primary
  action — see [THREAT-MODEL.md](THREAT-MODEL.md#accepted-risks--known-limitations)).

## Run / deploy

Requires Node 22+, an AWS account, and credentials configured locally.

```sh
npm install
npx --workspace @secure-notes/infra cdk bootstrap   # once per account/region
ALERT_EMAIL=you@example.com npm run deploy
```

> **New AWS accounts:** CloudFront creation is blocked until AWS Support
> verifies the account (open a support case; the deploy error includes the
> link). Until then deploy with `-c cdn=off`, which skips the two hosting
> stacks — everything else works from the local dev server.

**Reproducibility:** the whole stack is CDK — no manual console steps. The
Phase 5 checklist below includes deploying into a fresh AWS
account/region from scratch to confirm that claim.

<!-- TODO: run a fresh-account `cdk deploy` (npm install && cdk bootstrap
&& ALERT_EMAIL=... npm run deploy) into a clean account/region and confirm
no manual console steps were needed. -->

## Security smoke test

`npm run smoke` (operator AWS credentials required) creates two throwaway
Cognito users, then attacks the live API as each of them: unauthenticated and
forged-token requests, cross-user IDOR attempts, existence-probing with
random ids, malformed/oversized/forged-field payloads, the full sharing
access-control matrix — viewer/editor/owner rights, privilege-escalation
attempts, immediate revocation — and the owner-only audit trail (that it
records who did what, and that grantees can't read it). Because the pool
requires TOTP MFA, the script also completes real MFA enrollment: it takes
the enrollment secret and computes RFC 6238 codes itself (a ~20-line
`scripts/lib/totp.mjs`), exactly as an authenticator app would. All checks
must pass. Deployment config is read from SSM Parameter Store; test users
authenticate via a dedicated no-OAuth app client whose auth flow is callable
only with IAM credentials, and are deleted afterwards.

`npm run brute-force-demo` shows Cognito's identity-layer lockout: it fires
repeated wrong-password sign-ins against a throwaway user until the pool
answers "Password attempts exceeded," then proves the account is *locked*
(not merely rejecting bad guesses) by showing the correct password rejected
too.

## Local development

```sh
npm install
npm run dev --workspace @secure-notes/frontend   # http://localhost:5173
```

The SPA reads `frontend/public/config.json` (gitignored — public identifiers,
but environment-specific). Create it from the deployed stack outputs:

```json
{
  "authority": "https://cognito-idp.<region>.amazonaws.com/<UserPoolId>",
  "clientId": "<UserPoolClientId>",
  "cognitoDomain": "<CognitoDomainUrl>",
  "apiUrl": "<ApiUrl>"
}
```

## Cost

Fits in the AWS free tier except pennies (DynamoDB on-demand, Lambda,
CloudFront) — the budget alarm in `SecureNotes-Foundation` catches anything
unexpected.

## Layout

```
infra/     AWS CDK app (TypeScript) — all infrastructure as code
backend/   Lambda handlers (TypeScript)
frontend/  React SPA (Vite, TypeScript)
```
