# Secure Notes — Threat Model (STRIDE-lite)

## Scope & method

A one-page STRIDE-lite pass over the deployed architecture (see the diagram
in [README.MD](README.MD#architecture)). Data flow: **Browser → CloudFront
(edge) → API Gateway (authentication boundary) → Lambda (authorization
boundary) → DynamoDB.** Each arrow above is a trust boundary an attacker has
to cross.

## Assets (what we're protecting)

- **Note content and titles** — confidentiality (only owner + grantees can
  read) and integrity (only owner + editors can write).
- **Session tokens** — Cognito ID and access JWTs. Held in memory only, never
  written to `localStorage`.
- **Audit-trail integrity** — non-repudiation: a reliable record of who did
  what, that nobody (including a compromised handler) can rewrite.
- **Availability** of the API within the project's cost bounds.

## Attacker profiles considered

1. **An authenticated user attacking another user's data** — cross-user IDOR,
   privilege escalation via sharing. This is the primary threat for an
   app whose entire premise is per-user data isolation with selective sharing.
2. **An unauthenticated internet attacker** — forged or absent tokens, direct
   API calls.
3. **A credential-stuffing / brute-force attacker** at the identity layer.
4. **An attacker holding a stolen/leaked token** (e.g. via a compromised
   client device).
5. *(Out of scope)* AWS account compromise or a malicious insider with
   console/IAM access — that's a different, org-level threat model.

## Trust boundaries as built

- **Edge:** CloudFront enforces HTTPS-only; the S3 origin is private and
  reachable only via Origin Access Control; a security-headers policy adds
  HSTS and related protections.
- **API:** the Cognito JWT authorizer verifies every request's token
  (signature, expiry, issuer) *before* a Lambda ever runs — every route
  except the deliberately public `/hello`.
- **Data:** each Lambda has its own IAM role, scoped to specific actions on
  specific tables; DynamoDB is encrypted at rest with AWS-managed KMS keys.

## Top threats → mitigations

| # | STRIDE | Threat | Mitigation (as built) |
|---|--------|--------|------------------------|
| 1 | Spoofing | Forged or absent JWT reaches the API | Cognito JWT authorizer on every route but `/hello`; verification happens at the gateway, never in handler code |
| 2 | Info. disclosure / Elevation of privilege | User A reads or edits User B's note (IDOR) | Every note operation goes through `authorize()`: role is resolved from DB records (owner via `ownerId`, viewer/editor via a share record); no access → 404 (hides existence), insufficient role → 403 |
| 3 | Elevation of privilege | An editor tries to share, revoke, or read the audit trail | Sharing, deletion, and audit reads are owner-only by role rank (`viewer(1) < editor(2) < owner(3)`); the shares Lambda is the only one holding `cognito-idp:ListUsers`, and the audit Lambda can't write anything at all |
| 4 | Tampering / Repudiation | An attacker (or a bug) rewrites or erases audit history to hide an action | Append-only is an **IAM** property, not a code convention: every writer role has `PutItem` only on the audit table (no `UpdateItem`/`DeleteItem`); the audit reader has `Query` only and no write permission anywhere |
| 5 | Spoofing | Credential stuffing / brute-force sign-in attempts | Layered: Cognito's built-in temporary lockout at the identity layer, plus API Gateway stage throttling (10 req/s, burst 20); required TOTP MFA blunts the value of a guessed password even if lockout is bypassed |
| 6 | Info. disclosure | Secrets or sensitive data leak via code, logs, or storage | No stored secrets by design (public PKCE client, IAM-based DB access instead of passwords); structured logs record IDs only — never note content, emails, or tokens; TLS enforced end-to-end; KMS at rest |

## Accepted risks & known limitations

Honest v1 scope — these are known, not overlooked:

- **Audit writes are best-effort, not transactional.** An audit event is
  written *after* the primary action succeeds; if the audit write itself
  fails, it's logged loudly but doesn't fail the request that already
  succeeded. A crash in that narrow window leaves an unaudited action.
  Tracked as a next step (see README).
- **A deleted note's audit trail is table-only.** Once a note is deleted,
  the owner-only API check can no longer resolve an owner, so "who deleted
  it" stays answerable only via direct table inspection — not through the
  UI or API. The rows themselves are never removed.
- **`authorize()` and the write are two separate steps.** A share revoked in
  the millisecond gap between the authorization check and the write can
  still let that one write through. Accepted: the window is milliseconds
  wide and grants no escalation beyond the single in-flight request.

## Deliberately out of scope

WAF, customer-managed KMS keys, real-time collaborative editing, public
(unauthenticated) share links, and Cognito's advanced-security (Plus) tier
were all considered and cut — see [README.MD](README.MD#what-we-deliberately-did-not-build)
for the one-line reason behind each.
