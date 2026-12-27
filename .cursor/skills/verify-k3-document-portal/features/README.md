# K3 Client Document Portal verification map

This directory is the maintained source for verifying the user-facing behavior of the K3 Client Document Portal. Read the index before driving the app, then use the matching feature file as the recipe.

## Baseline preconditions

- Work from the repository root of the K3 document portal (`package.json` name `k3-document-portal`).
- Dependencies and Chromium are installed (`pnpm install`; `pnpm exec playwright install chromium` if the browser is missing).
- Launch the production build with `node .cursor/skills/verify-k3-document-portal/helpers/verify-k3.mjs launch --run-id "$RUN_ID"` using a unique `RUN_ID` for every verification run.
- The launcher allocates a free `127.0.0.1` port, creates an empty scratch database at `test-results/pstack-verification/scratch/$RUN_ID/app.db`, runs `pnpm build`, and starts `node dist-server/index.js` with only that scratch `DATABASE_PATH` and `PORT`.
- Seed state from that empty database: seeded user `user-1` (Alex Morgan) is `uploader` in Organisation A (`org-a`) and `viewer` in Organisation B (`org-b`); Organisation A starts with no documents; Organisation B starts with exactly one synthetic sample document, `sample-welcome.txt` (`doc-sample-org-b`, `text/plain`).
- Run `doctor --run-id "$RUN_ID"` and require its usable readiness checks to pass: seeded user and roles via `/api/me`, Organisation A empty list, Organisation B sample list, sample attachment/nosniff bytes, fresh idempotent database seed, process identity, owned port, built UI asset, and matching git revision.
- Never drive the default `./data/app.db`, `pnpm dev` ports `3001`/`5173`, the Playwright E2E server on `3101` (`test-results/e2e.db`), or a server started by someone else. Every run uses its own run id, port and scratch database.
- Use synthetic data only. Do not commit databases, uploads, downloads, screenshots, logs, traces or other generated evidence.

## Driving conventions

- Start every recipe from the baseline state unless its preconditions say otherwise. `drive --feature all` runs the features in dependency order from one fresh launch.
- Prefer the stable `data-testid` handles, ARIA roles/names and scoped `/api/orgs/:orgId/...` routes named in each feature file over CSS or DOM position.
- Treat every command as literal. Pass `--run-id "$RUN_ID"` on every helper invocation; `K3_VERIFY_RUN_ID` can be exported instead.
- Drive browser actions through `verify-k3.mjs drive --run-id "$RUN_ID" --feature <id|all>`, which uses real headless Chromium via `@playwright/test` against the launched production server.
- Do not use mocks, request interception, localStorage/cookie injection or test-only endpoints. The only seeded auth is the server's own seeded stub, loaded by visiting `/`.
- Restore baseline state for another run by cleaning up that run and launching a new run id. Cleanup must not remove retained proof artifacts.
- `pnpm test:e2e` deletes Playwright's default `test-results/` directory at the start of a run, including `test-results/pstack-verification/`; run the existing E2E suite before retaining proof here, or copy proof out first.

## Proof and skip reporting

- Start from a successful `launch` and `doctor`, then retain evidence from `drive` under `test-results/pstack-verification/evidence/$RUN_ID/`.
- Capture the user action and the resulting visible state, not only the final screen: screenshots plus ARIA/text snapshots and JSON steps.
- Pair UI proof with server/database side effects: HTTP status/body/headers and exact bytes for routes, read-only SQLite row metadata/content SHA-256/counts for mutations, and the before/after state for rejections.
- Record the feature id, entry point, selectors used and every artifact in `drive-<feature>.json` (or `drive-all.json` for the full pass).
- Report an unreachable path with the attempted command and the unmet precondition, and state it as inconclusive or failed. Do not report a skipped entry point as verified through a different path, and do not weaken a journey to make it pass.
- Run `cleanup --run-id "$RUN_ID"` after every run, including failures. Confirm `cleanup-receipt.json` has `evidenceRetained: true` and `proofArtifactsPreserved: true`, and confirm the named evidence files still exist.

## Feature entry contract

Each feature file starts with an H1 title and one paragraph describing the user-visible behavior. It then uses exactly four H2 sections in this order.

1. `Sub-features` lists short IDs with one line for each behavior.
2. `How to get to it (user POV)` lists every user entry point.
3. `Driving it with verify-k3` starts with `Preconditions:` and uses labeled bullets that pair each user action with an exact command or real selector and observable result.
4. `Gotchas` lists traps that can waste or invalidate a verification run.

Keep implementation details out of the map. Name only user paths, stable handles, required state, commands, and observable proof.

## Features

- [Organisation and role switching](./organisation-switching.md) covers starting organisation, role-aware controls, list isolation and non-member rejection.
- [Uploader upload](./uploader-upload.md) covers uploader success, list refresh, database/bytes side effects and fresh-process restart persistence.
- [Viewer read-only](./viewer-readonly.md) covers the viewer read-only UI and direct server rejection of viewer upload attempts.
- [Safe download](./safe-download.md) covers browser and scoped HTTP attachment downloads, exact bytes and cross-organisation 404 isolation.
- [Upload failure](./upload-failure.md) covers disallowed-type and MIME/extension mismatch failures with no stored side effects.
