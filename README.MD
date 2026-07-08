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
- [ ] Phase 4 — Audit logging, rate limiting, hardening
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
  TOTP MFA available (enforced in Phase 4), hosted login with Authorization
  Code + PKCE, user-enumeration protection on the client.
- `SecureNotes-Data` — DynamoDB single-table (notes + shares + GSI for
  per-user listing), AWS-managed KMS encryption at rest, point-in-time
  recovery.
- `SecureNotes-Api` — API Gateway + Lambdas. Every route sits behind the
  Cognito JWT authorizer except `/hello`, the deliberate public exception.
  Notes endpoints are split across three functions with disjoint IAM: read
  (`GetItem/Query/BatchGetItem` — physically cannot write), write (reads only
  to authorize, plus `Put/Update/DeleteItem`), and shares (the only one
  allowed `cognito-idp:ListUsers`, for email → user lookup). Every request
  passes through a single `authorize()` gate that resolves the caller's role
  (owner / editor / viewer) from database records: no access → 404 (existence
  hidden), insufficient role → 403. Editors deliberately cannot grant or list
  shares — no privilege escalation path. Input is validated with strict zod
  schemas before anything touches the database.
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
random ids, malformed/oversized/forged-field payloads, and the full sharing
access-control matrix — viewer/editor/owner rights, privilege-escalation
attempts, and immediate revocation — 35 checks that must all pass. Test users
authenticate via a dedicated no-OAuth app client whose auth flow is callable
only with IAM credentials, and are deleted afterwards.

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
