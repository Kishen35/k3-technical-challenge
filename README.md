# K3 Client Document Portal

A small TypeScript modular monolith for the K3 full-stack technical challenge. The application uses Express, React/Vite and SQLite, with Vitest/Supertest and Playwright for verification.

## Setup

Requirements: Node.js 22 and pnpm 12.31.0.

```sh
pnpm install
pnpm dev
```

The web development server runs at `http://127.0.0.1:5173` and proxies API requests to Express at `http://127.0.0.1:3001`.

`pnpm install` installs the Husky pre-commit hook. Each commit runs `pnpm typecheck` and `pnpm lint`.

## Backend and API

The Express API serves `/api` and the built Vite assets from `dist/` on one port. SQLite data is stored at `DATABASE_PATH` when set, otherwise `./data/app.db`. The schema (`users`, `organisations`, `memberships`, `documents`) and synthetic seed are created with idempotent `CREATE TABLE IF NOT EXISTS` / `INSERT OR IGNORE` statements, so restarts preserve uploaded documents and never duplicate seeded rows. File bytes are stored as a SQLite `BLOB`.

Seeded synthetic data: user `user-1` (Alex Morgan) is an `uploader` in Organisation A (`org-a`) and a `viewer` in Organisation B (`org-b`); Organisation B starts with one sample text document. Authentication is a server-side seeded stub. Roles are always read from `memberships`, and a shared guard on `/api/orgs/:orgId/*` resolves membership before handlers or multipart parsing run. Organisation scope comes only from the route parameter.

| Method | Route | Access | Response |
| --- | --- | --- | --- |
| `GET` | `/api/health` | public | `{ status: "ok" }` |
| `GET` | `/api/me` | seeded user | `{ id, name, organisations: [{ id, name, role }] }` |
| `GET` | `/api/orgs/:orgId/documents` | member | `{ documents: DocumentMetadata[] }` |
| `POST` | `/api/orgs/:orgId/documents` | uploader | `201 { document: DocumentMetadata }` |
| `GET` | `/api/orgs/:orgId/documents/:documentId` | member | attachment bytes |

`DocumentMetadata` is `{ id, originalName, mimeType, sizeBytes, uploadedBy, createdAt }`. Errors use `{ error: string }` with generic messages. Uploads use multipart field `file`, are limited to 5 MiB, and allow only PDF, plain text, PNG and JPEG when the extension matches the MIME type. Downloads use `Content-Disposition: attachment` and `X-Content-Type-Options: nosniff`; uploaded files are never exposed through static serving.

Example with the dev server running:

```sh
curl http://127.0.0.1:3001/api/me
curl http://127.0.0.1:3001/api/orgs/org-b/documents
curl -F "file=@sample.pdf;type=application/pdf" http://127.0.0.1:3001/api/orgs/org-a/documents
```

`pnpm test` includes Supertest integration coverage for role enforcement, tenant isolation, upload validation and a fresh-process restart test that uploads to a temporary database, stops the server process, starts a new process on the same database, and checks list metadata and downloaded bytes.

## Verification

```sh
pnpm typecheck
pnpm lint
pnpm test
pnpm build
pnpm test:e2e
```

Playwright builds the application and starts its production server automatically. Install Chromium once locally if needed:

```sh
pnpm exec playwright install chromium
```

## CI and pull requests

Every agent works in a separate worktree on a short-lived branch and opens a pull request. Immediately after opening it, the agent links the full PR URL to its active Orca worktree with `orca reference add <pull-request-url> --worktree active --json`. This enables PR-aware automation and merged-worktree cleanup.

The active GitHub **Protect main** ruleset requires a pull request and blocks direct pushes, deletion and force-pushes. No human approval count is required for this solo exercise.

Typechecking and linting run locally through the pre-commit hook. Pull requests run only the advisory OpenCode review. After a merge to `main`, CI builds the app, runs browser E2E tests, then runs the deterministic pstack document-portal verification helper (`launch`, `doctor`, `drive --feature all`) under a unique run id derived from the workflow run and attempt. Cleanup always runs afterwards with `cleanup --run-id`, stopping only the run's verified PID, removing scratch databases and state, and retaining evidence. Playwright diagnostics (`playwright-results-<run_number>`) and pstack evidence (`pstack-verification-<run_id>-<run_attempt>`, including `cleanup-receipt.json`, `drive-all.json` and server logs) are uploaded as workflow artifacts on success and failure; scratch databases, state files and secrets are not uploaded. A post-merge failure creates or updates the open issue titled **Post-merge verification failing on main**, linking the run and artifacts. Hosted Ubuntu execution of the pstack helper is verified after merge; local Windows runs prove the commands but not the hosted Ubuntu environment.

### OpenCode PR reviews

Non-draft pull requests can receive an OpenCode code review when they are opened, updated, reopened or marked ready for review. Reviews are limited to 120 words and three actionable findings, with an advisory merge assessment, file references and concrete fixes. They are not PR descriptions or automatic approvals: green deterministic CI and human review remain necessary. A dedicated read-only OpenCode agent limits reviews to repository inspection and git history/diff commands, with no edits, tests, package installation or web access. The workflow validates the required review headings before publishing, so malformed model output fails the advisory job instead of replacing the previous review.

The review workflow is disabled until these repository settings are configured:

1. Add an Actions secret named `OPENCODE_API_KEY` containing an OpenCode API key.
2. Add an Actions variable named `OPENCODE_SUMMARY_ENABLED` with the value `true`.
3. Optionally set `OPENCODE_MODEL`; it defaults to `opencode-go/deepseek-v4.1-flash-fast` (DeepSeek V4.1 Flash 1214 Fast).

With GitHub CLI, the first two settings can be configured without pasting credentials into chat:

```sh
gh secret set OPENCODE_API_KEY
gh variable set OPENCODE_SUMMARY_ENABLED --body true
```

For security, automatic reviews run only for pull requests from branches in this repository, not forks. Re-running the workflow updates its existing review comment instead of adding another one.
