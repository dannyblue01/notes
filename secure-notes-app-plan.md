# Secure Notes App — Architecture & Build Plan

Two builders (one senior full-stack, one early-career learning security engineering) building a portfolio-grade secure notes app on AWS in 4–6 weekends. The point is not the CRUD — it's demonstrable, correctly-implemented security practices the junior builder can explain in an interview. Priorities: a *finished* v1 over an ambitious half-build; every phase ends with something working and demoable.

**Stack:** AWS CDK (TypeScript) for infra · TypeScript/Node Lambdas · minimal React SPA (Vite) · 4–6 weekend budget.

---

## 1. Architecture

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
                  └─────────┬──────────┘      │  - TOTP MFA             │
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

   Cross-cutting: CloudTrail (AWS control-plane audit) · CloudWatch Logs
   (structured app logs) · SSM Parameter Store (config, no secrets in code)
   · all infra defined in CDK (TypeScript)
```

**Key design decisions (and the "why" for the README later):**

- **Authorization lives in the Lambdas, backed by DynamoDB records — never the client.** Every handler runs the same sequence: validate input → load the note's ownership/share records → check the caller's `sub` (from the JWT claims API Gateway verified) against the required role → act → append an audit event. A shared `authorize(userId, noteId, requiredLevel)` helper makes this uniform and testable.
- **DynamoDB single-table design** (given up front so nobody burns a weekend on data modeling):
  - `PK=NOTE#<noteId>`, `SK=META` — note content, `ownerId`, timestamps
  - `PK=NOTE#<noteId>`, `SK=SHARE#<granteeUserId>` — `role: viewer|editor`
  - GSI1: `GSI1PK=USER#<userId>`, `GSI1SK=NOTE#<noteId>` on both item types → "my notes" and "shared with me" in one query
  - Audit table: `PK=NOTE#<noteId>`, `SK=<ISO timestamp>#<eventId>` — actor, action (`created|viewed|updated|shared|unshared|deleted`), target. Append-only: the audit Lambda role gets `Query` only; other roles get `PutItem` only on this table.
- **One IAM role per Lambda, scoped to actions AND resources.** e.g. the notes-read path gets `dynamodb:GetItem`/`Query` on the notes table only; the shares Lambda can write `SHARE#` items but has no business touching S3 or other tables. CDK makes these diffs easy to show in the README.
- **Rate limiting is layered, not hand-rolled:** Cognito's built-in temporary lockout on repeated failed sign-ins (brute-force protection at the identity layer) + API Gateway stage throttling (burst/rate limits) for the API. No WAF in v1 — real cost, marginal demo value; list it as a documented "next step."
- **Secrets honesty:** this architecture has almost no secrets by design (Cognito client is public+PKCE, DynamoDB access is IAM-role-based, not password-based). That itself is a security talking point. Use SSM Parameter Store for environment config (user pool ID, table names) to demonstrate the pattern, and state in the README *why* there are no Secrets Manager entries: the best secret is one that doesn't exist.
- **Encryption:** DynamoDB AWS-managed KMS encryption at rest, S3 SSE, TLS enforced end-to-end (CloudFront HTTPS-only, API Gateway is TLS-only by default). Skip customer-managed KMS keys in v1 (cost + complexity, little demo value).
- **Sharing conflicts:** editor shares use last-write-wins with an `updatedAt` conditional check that returns 409 on stale writes. No real-time collaboration — that's a rabbit hole (see §4).

---

## 2. Build phases (each ends working & demoable)

### Phase 0 — Foundations (half a weekend)
Repo (monorepo: `infra/`, `backend/`, `frontend/`), CDK bootstrap, a hello-world Lambda behind API Gateway deployed via `cdk deploy`, CloudTrail enabled on the account, budget alarm set (protects the wallet).
**Security concepts taught:** infrastructure as code as a security practice (reviewable, reproducible, no console drift); CloudTrail as the account-level audit baseline; separate AWS account/profile hygiene.

### Phase 1 — Authentication (1 weekend)
Cognito User Pool (email sign-up, strong password policy, TOTP MFA available), React SPA with sign-up/sign-in using **Authorization Code + PKCE via a library** (`react-oidc-context` or `oidc-client-ts` — do not hand-roll token handling), API Gateway Cognito authorizer on a `GET /me` endpoint, S3+CloudFront hosting with Origin Access Control (bucket stays private).
**Demo at end:** log in on a real URL, call an authenticated endpoint, watch an unauthenticated call get 401.
**Security concepts taught:** authN vs authZ; OAuth2/OIDC flows and why PKCE for SPAs; JWT structure and where verification happens (the authorizer, not your code); why tokens live in memory rather than localStorage; TLS everywhere.

### Phase 2 — Private notes CRUD + least privilege (1 weekend)
Notes Lambda with create/read/update/delete/list for the caller's *own* notes. DynamoDB table per the schema above. Input validation with `zod` on every handler (shared schema module). Per-function IAM roles in CDK, deliberately minimal.
**Demo at end:** two users each see only their own notes; user B requesting user A's note ID gets 403/404.
**Security concepts taught:** IDOR and why ownership is checked server-side on every request; least-privilege IAM (do the exercise: start with zero permissions, add only what AccessDenied demands); input validation at the trust boundary; encryption at rest.

### Phase 3 — Sharing & fine-grained authorization (1–1.5 weekends)
Shares Lambda: grant/revoke viewer or editor per note (owner-only operations, grantee looked up by email via Cognito `ListUsers` scoped permission). The `authorize()` helper now resolves owner/editor/viewer and every notes handler enforces it. "Shared with me" list via GSI. Frontend share dialog + role badges.
**Demo at end:** the access-control matrix works live — viewer can read but gets 403 on edit; revocation takes effect immediately; only owners can share.
**Security concepts taught:** fine-grained authorization models (this is the interview centerpiece — draw the access matrix: action × role); server-side enforcement vs UI hiding (demo that curl with a viewer's token still gets 403 on PUT); privilege escalation paths and why "editor" can't grant shares.

### Phase 4 — Audit, MFA, rate limiting, hardening (1 weekend)
Append audit events from every mutating + sharing + view action to the audit table; audit Lambda exposes "activity on my notes" (owner-only). Enforce/encourage TOTP MFA enrollment in the frontend. API Gateway throttling configured; verify Cognito lockout behavior by demoing a scripted brute-force attempt that gets locked out. Structured JSON logging (no note content in logs — log IDs, not bodies). Config into SSM Parameter Store. `npm audit`/Dependabot enabled.
**Demo at end:** share a note, view it as the grantee, show the owner's audit trail of exactly who did what and when; show the brute-force attempt getting locked out.
**Security concepts taught:** application-level audit trails vs CloudTrail (data plane vs control plane); non-repudiation and append-only design (writers can `PutItem` but nobody can update/delete audit rows); brute-force mitigation layers; log hygiene (logs are also a data store attackers read).

### Phase 5 — Polish, README, threat model (0.5–1 weekend)
Frontend cleanup pass, error states, empty states. Write the README/writeup (see §3). Write a one-page threat model. Record a short demo GIF. Fresh-account `cdk deploy` test to prove reproducibility.
**Security concepts taught:** threat modeling (STRIDE-lite over the architecture diagram); communicating security decisions — the skill interviews actually test.

Total: ~5–6 weekends with slack. If time runs short, the pre-agreed cut line is: ship Phase 3 with **viewer-only sharing** (drop editor role) and trim Phase 4's audit UI to raw table entries.

---

## 3. README / portfolio writeup outline

Structure it as a security engineering document that happens to have a run guide, not the reverse:

1. **What it is + 30-second demo GIF** (login with MFA → create → share → viewer blocked from editing → owner's audit trail).
2. **Architecture diagram** with trust boundaries drawn on it (browser / edge / API / data).
3. **Threat model (one page):** assets (note content, tokens, audit integrity), attackers considered (other users, credential stuffing, stolen token), and the top ~6 threats mapped to the mitigation each one got. This section alone puts the project ahead of 95% of portfolio apps.
4. **Security decisions and why** — the heart of it. One short subsection each: server-side authz on every request (with the curl-as-viewer 403 example); least-privilege IAM (show one Lambda's actual policy JSON); why PKCE and in-memory tokens; append-only audit design; layered rate limiting; "where are the secrets?" (why there deliberately aren't any).
5. **What we deliberately did NOT build** — WAF, customer-managed KMS, real-time collab, public share links — each with a one-line reason. Demonstrating scoping judgment reads as senior.
6. **What I'd do next** (per-user KMS encryption context, security alerting on anomalous access patterns, CI with `cdk-nag`/IAM policy linting).
7. Run/deploy instructions, cost notes (fits in free tier except pennies), license.

---

## 4. Time-sink warnings (simplify these up front)

1. **Cognito auth UI flows — the #1 trap.** Token refresh, MFA enrollment, password reset eat entire weekends if hand-rolled. Use `react-oidc-context` with Cognito's managed login page for v1; custom-branded auth UI is a "next step."
2. **Custom domains + ACM certificates.** Skip entirely; use the default `*.cloudfront.net` domain. DNS + cert validation can burn an evening for zero security learning.
3. **CORS.** Budget an hour of confusion; it always happens. Tip: API Gateway needs CORS headers on error/4xx responses too (gateway responses), or every auth failure looks like a CORS bug.
4. **DynamoDB single-table design paralysis.** The schema is specified above — implement it as written rather than redesigning.
5. **IAM AccessDenied loops.** Educational the first three times, demoralizing after. Timebox: if a policy fight exceeds 30 min, the senior dev pairs on it.
6. **Editor-share conflict resolution.** Last-write-wins with a 409 on stale `updatedAt`, nothing fancier. Real-time collaborative editing is a different project.
7. **WAF and Cognito's advanced-security (Plus) tier.** Both cost real money monthly. Document as next steps instead.
8. **Frontend polish creep.** Timebox styling to the Phase 5 allowance; the demo GIF only needs to look clean, not beautiful.
