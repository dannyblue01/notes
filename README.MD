# Secure Notes

A notes app where users create private notes and share them with specific
other users (viewer or editor per note) — built as a security engineering
portfolio project on AWS. The full architecture, build phases, and threat
considerations are in [secure-notes-app-plan.md](secure-notes-app-plan.md).

> This README gets its full security writeup in Phase 5. For now it tracks
> project status and how to run what exists.

## Status

- [x] Phase 0 — Foundations: CDK monorepo, CloudTrail, budget alarm, hello-world API
- [x] Phase 1 — Authentication: Cognito hosted login (code + PKCE), protected `GET /me`,
      React SPA. *CloudFront hosting pending AWS account verification — see below.*
- [x] Phase 2 — Private notes CRUD + least-privilege IAM, verified by an
      automated security smoke test (`npm run smoke`)
- [x] Phase 3 — Sharing & fine-grained authorization (viewer/editor/owner matrix
      enforced server-side per request) + notes UI with share dialog and role badges
- [x] Phase 4 — Append-only audit trail (owner-only activity view), required
      TOTP MFA, layered rate limiting (Cognito lockout + API Gateway throttling),
      structured id-only logging, config in SSM Parameter Store, Dependabot
- [ ] Phase 5 — Polish, threat model, this README

## Layout

```
infra/     AWS CDK app (TypeScript) — all infrastructure as code
backend/   Lambda handlers (TypeScript)
frontend/  React SPA (arrives in Phase 1)
```

## Deploy

Requires Node 22+, an AWS account, and credentials configured locally.

```sh
npm install
npx --workspace @secure-notes/infra cdk bootstrap   # once per account/region
ALERT_EMAIL=you@example.com npm run deploy
```

Stacks (all in us-east-1):

- `SecureNotes-Foundation` — CloudTrail (account audit baseline) and a monthly
  AWS Budget with email alerts. The alert email is intentionally not committed;
  provide it via `ALERT_EMAIL` (or `-c alertEmail=...`) at deploy time.
- `SecureNotes-Auth` — Cognito User Pool: email sign-up, 12+ char passwords,
  **required** TOTP MFA (the hosted UI drives enrollment — QR code at first
  sign-in; no hand-rolled MFA UX), hosted login with Authorization Code +
  PKCE, user-enumeration protection on the client. Cognito's built-in
  temporary lockout on repeated failed sign-ins is the identity-layer
  brute-force defense.
- `SecureNotes-Data` — DynamoDB single-table (notes + shares + GSI for
  per-user listing) plus a separate **append-only audit table**, both with
  AWS-managed KMS encryption at rest; the notes table also has point-in-time
  recovery. Append-only is enforced by IAM, not code (see below). Non-secret
  config (table names, ids, API URL) is published to SSM Parameter Store
  under `/secure-notes/*`.
- `SecureNotes-Api` — API Gateway + Lambdas, with stage-level throttling
  (rate 10 / burst 20) as the API-layer half of the rate-limiting story.
  Every route sits behind the Cognito JWT authorizer except `/hello`, the
  deliberate public exception. Notes endpoints are split across four
  functions with disjoint IAM: read (`GetItem/Query/BatchGetItem` on notes —
  cannot modify a note), write (reads only to authorize, plus
  `Put/Update/DeleteItem`), shares (the only one allowed
  `cognito-idp:ListUsers`, for email → user lookup), and audit (`Query` on
  the audit table + `GetItem` on notes to resolve ownership — cannot write
  anything). Every request passes through a single `authorize()` gate that
  resolves the caller's role (owner / editor / viewer) from database records:
  no access → 404 (existence hidden), insufficient role → 403. Editors
  deliberately cannot grant or list shares, or read the audit trail — no
  privilege escalation path. Input is validated with strict zod schemas
  before anything touches the database.

  **Append-only audit trail:** every mutating, sharing, and *viewing* action
  appends one event (`PK=NOTE#<id>`, `SK=<timestamp>#<eventId>`) recording
  actor, action, and target. Append-only is an IAM property, not a code
  convention: the three handler roles hold `PutItem` on the audit table and
  nothing else (no `Update`/`Delete` — history cannot be rewritten; no
  `Query` — grantees cannot snoop each other), while the audit reader holds
  `Query` only. `GET /notes/{id}/audit` exposes the trail to the note's
  **owner only**. Application logs are structured JSON and log identifiers
  only — never note titles, content, emails, or tokens.
- `SecureNotes-Hosting` / `SecureNotes-FrontendDeploy` — private S3 bucket
  behind CloudFront (Origin Access Control) serving the SPA plus a generated
  runtime `config.json`.

> **New AWS accounts:** CloudFront creation is blocked until AWS Support
> verifies the account (open a support case; the deploy error includes the
> link). Until then deploy with `-c cdn=off`, which skips the two hosting
> stacks — everything else works from the local dev server.

## Security smoke test

`npm run smoke` (operator AWS credentials required) creates two throwaway
Cognito users, then attacks the live API as each of them: unauthenticated and
forged-token requests, cross-user IDOR attempts, existence-probing with
random ids, malformed/oversized/forged-field payloads, the full sharing
access-control matrix — viewer/editor/owner rights, privilege-escalation
attempts, immediate revocation — and the owner-only audit trail (that it
records who did what, and that grantees can't read it). Because the pool now
requires TOTP MFA, the script also completes real MFA enrollment: it takes
the enrollment secret and computes RFC 6238 codes itself (a ~20-line
`scripts/lib/totp.mjs`), exactly as an authenticator app would. All checks
must pass. Deployment config is read from SSM Parameter Store; test users
authenticate via a dedicated no-OAuth app client whose auth flow is callable
only with IAM credentials, and are deleted afterwards.

`npm run brute-force-demo` shows Cognito's identity-layer lockout: it fires
repeated wrong-password sign-ins against a throwaway user until the pool
answers "Password attempts exceeded," then proves the account is *locked* (not
merely rejecting bad guesses) by showing the correct password rejected too.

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
