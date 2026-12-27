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

Every agent works in a separate worktree on a short-lived branch and opens a pull request. Do not commit directly to `main`. The active GitHub **Protect main** ruleset requires a pull request and green **Test and build** and **Browser E2E tests** checks, and blocks deletion and force-pushes. No human approval count is required for this solo exercise.

Typechecking and linting run locally through the pre-commit hook, not in GitHub Actions. CI runs API tests, a production build and browser E2E tests on pull requests and after merges to `main`. A post-merge E2E failure uploads Playwright diagnostics and creates or updates the open issue titled **Post-merge E2E tests failing on main**.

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
