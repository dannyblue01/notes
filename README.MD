# Secure Notes

A notes app where users create private notes and share them with specific
other users (viewer or editor per note) — built as a security engineering
portfolio project on AWS. The full architecture, build phases, and threat
considerations are in [secure-notes-app-plan.md](secure-notes-app-plan.md).

> This README gets its full security writeup in Phase 5. For now it tracks
> project status and how to run what exists.

## Status

- [x] Phase 0 — Foundations: CDK monorepo, CloudTrail, budget alarm, hello-world API
- [ ] Phase 1 — Authentication (Cognito, PKCE, MFA)
- [ ] Phase 2 — Private notes CRUD + least-privilege IAM
- [ ] Phase 3 — Sharing & fine-grained authorization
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
- `SecureNotes-Api` — API Gateway + hello-world Lambda proving the pipeline:
  `GET <ApiUrl>/hello`
