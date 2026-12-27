# AGENTS.md

Engineering rules, architecture boundaries, and verification requirements for this repository.

## Scope & Data Hygiene

- Reference requirements doc: [`docs/full-stack-software-engineer-interview-challenge-v3.docx`](docs/full-stack-software-engineer-interview-challenge-v3.docx) — check it for functional requirements, out-of-scope boundaries, and acceptance expectations before expanding scope.
- Multi-brand client portal **document upload** feature where permissions depend on a user's organisation and role (`uploader` or `viewer`).
- **Synthetic data only.** Never commit, seed, test with, or pass real client or K3 data into AI tools or external services.

## Tech Stack

- **Runtime / Language:** Node.js + TypeScript (`strict: true`, `noUncheckedIndexedAccess: true`)
- **Package manager:** `pnpm`
- **Backend:** Express
- **Frontend:** Vite + React
- **Database:** SQLite (`better-sqlite3`, persisted at `./data/app.db`)
- **Validation:** Zod
- **Tests:** Vitest + Supertest (API, authz, restart persistence) and Playwright (end-to-end UI)

Keep the design minimal: a single-process modular monolith (`server/` + `web/`). Do not add microservices, Docker requirements, external object storage, or heavy UI libraries unless explicitly requested.

## Architecture & API Conventions

All document routes are organisation-scoped and mount behind one shared authorisation guard:

```text
GET  /api/orgs/:orgId/documents
POST /api/orgs/:orgId/documents
GET  /api/orgs/:orgId/documents/:documentId
```

- **Authz middleware first:** Every `/api/orgs/:orgId/*` route must pass through a single server-side guard that resolves the user's membership and role from SQLite before running the handler — and **before** buffering multipart upload bytes.
- **Single source of truth for tenant scope:** Read organisation context strictly from `req.params.orgId`. Ignore any `orgId` sent in query params or request bodies.
- **Production serving:** Express serves both `/api` and the built Vite assets from `dist/` on one port.

## Data Model & Persistence

SQLite tables (file-backed at `./data/app.db`, gitignored):

- `users (id, name)`
- `organisations (id, name)`
- `memberships (user_id, organisation_id, role)` — role is `'uploader'` or `'viewer'`
- `documents (id, organisation_id, original_name, mime_type, size_bytes, content BLOB, uploaded_by, created_at)`

Rules:

- Store file bytes as a SQLite `BLOB` so metadata and file content commit atomically and survive process restarts without orphan files.
- **Seeding must be idempotent** (`INSERT OR IGNORE` / existence checks). Restarting the app must never wipe uploaded documents or duplicate seeded rows.
- Default synthetic seed: one test user (`uploader` in Organisation A, `viewer` in Organisation B) and one sample document in Organisation B.

## Security Invariants (Non-Negotiable)

1. **Never trust client-supplied identity or role.** Resolve the user on the server (seeded auth stub for this slice) and read their role exclusively from the `memberships` table.
2. **Prevent cross-tenant access (IDOR / BOLA).** Always scope document queries by **both** `id` and `organisation_id` (`WHERE id = ? AND organisation_id = ?`). Return `404` when a document is not found in the requested organisation so existence is not leaked across organisations.
3. **Reject unauthorised uploads early.** Return `403` for `viewer` or non-member `POST` requests before parsing or storing uploaded file bytes.
4. **Parameterized SQL only.** Never interpolate request values into SQL strings.
5. **Upload hygiene.** Enforce maximum file size and an allowlist of MIME types / extensions. Treat `original_name` strictly as untrusted display data (never use it as a filesystem path).
6. **Safe downloads.** Serve downloaded content with `Content-Disposition: attachment` and `X-Content-Type-Options: nosniff`. Never expose uploaded files through a public static directory.
7. **Generic errors.** Do not leak stack traces, SQL errors, or internal paths in API responses.

## Code Quality & Drift Guardrails

- Keep changes small, cohesive, and scoped to the task. Avoid speculative abstractions.
- Validate route params and inputs with Zod at the HTTP boundary.
- Do not weaken `tsconfig` strict flags, bypass shared authz middleware, or skip/delete tests to make checks pass.
- Any new route under `/api/orgs/:orgId` must include integration tests covering authorised access, rejected role access, and cross-organisation isolation.
- Do not assume hiding UI controls enforces security — always verify rejection directly against the HTTP API.

## Verification

Run these checks before declaring work complete (adjust script names only if `package.json` defines equivalents):

- `pnpm typecheck`
- `pnpm lint`
- `pnpm test` — includes server-side role/org enforcement and a **fresh-process restart test** (upload -> stop server & close DB -> start fresh server on same DB -> confirm document is listed and bytes match)
- `pnpm test:e2e` — Playwright journey covering org switching, list isolation, upload availability per role, upload success state, and upload failure state
- `pnpm build`

## Documentation & Git Workflow

- Document architecture, trade-offs, and deferred items concisely in `README.md` (no separate sprawl unless the doc grows large).
- Every agent must work in a separate worktree on a short-lived feature branch off `main`, then push that branch and open a pull request. Never commit directly to `main` or share a worktree with another agent.
- Immediately after opening a pull request, link its full URL to the active Orca worktree with `orca reference add <pull-request-url> --worktree active --json`. Confirm the PR appears in `linkedItems`; this is required for PR-aware automation and merged-worktree cleanup.
- Keep commits focused and keep `main` runnable. The Husky pre-commit hook must run `pnpm typecheck` and `pnpm lint`; do not bypass it without explaining why.
- Typechecking and linting run locally through the pre-commit hook, not in GitHub Actions. Pull requests run only the advisory OpenCode review. After a merge to `main`, CI builds the app and runs Playwright E2E tests, opening or updating an issue on failure. Do not make the AI review a required merge check or an automatic approval.

### Pull request verification and proof

- Every newly opened pull request, including drafts, must contain both exact verification commands/outcomes and reviewer-accessible proof attached or embedded in the PR description. Local filesystem paths alone are not proof.
- Drafts with incomplete verification must attach evidence of their current state and explicitly disclose failing, pending or unrun checks. Full proof is required before marking ready for review.
- Proof must fit the change:
  - **UI changes:** representative screenshot(s) or video of the changed real user flow.
  - **API/persistence changes:** test reports/logs and, where relevant, byte/restart evidence.
  - **Documentation/process-only changes:** lint/typecheck output or another reviewable artifact.
- Never commit real client/K3 data or generated databases/uploads solely as evidence.
- Follow `.github/pull_request_template.md` (Summary, Verification, Proof of testing). This is a PR description guardrail only: do not add new CI checks or change the local pre-commit, advisory PR review or post-merge E2E pipeline.
