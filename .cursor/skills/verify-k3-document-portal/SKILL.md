---
name: verify-k3-document-portal
description: "Verify the K3 Client Document Portal, a browser document upload portal served by Express and React from one production port, by launching an isolated production instance from an empty scratch database, checking readiness, driving real Playwright user journeys, inspecting scoped HTTP and SQLite side effects, and retaining inspectable evidence. Use when verifying document portal UI, API, authorisation, download, upload-failure, or persistence changes, or when asked to prove this app's behavior end to end."
---

# Verify the K3 Client Document Portal

This skill proves the real K3 document portal behavior without mocks or test-only endpoints. It drives the production build (`dist/` + `dist-server/index.js`) in headless Chromium, checks the scoped HTTP routes directly, and reads the same SQLite database the server is using. All data is synthetic.

The primary surface is the single-page web UI at `/` served by Express on one port. The secondary surface is the organisation-scoped HTTP API under `/api/orgs/:orgId/...`; the skill uses it to verify security and side effects that the UI alone cannot prove. A real process restart on the same database proves persistence.

## Launch

Run every command from the repository root. Dependencies and Chromium must already be installed (`pnpm install` and `pnpm exec playwright install chromium` if needed). Pick one unique run id per verification run and keep it in the shell:

```sh
export RUN_ID="verify-$(date +%Y%m%d-%H%M%S)"
node .cursor/skills/verify-k3-document-portal/helpers/verify-k3.mjs launch --run-id "$RUN_ID"
```

`launch` does the following:

- Runs `pnpm build` and writes `test-results/pstack-verification/evidence/$RUN_ID/launch-build.log`. A failed build stops before starting a server.
- Creates a fresh scratch directory `test-results/pstack-verification/scratch/$RUN_ID/` and an empty SQLite file at `scratch/$RUN_ID/app.db`. It refuses to reuse an existing database, existing state file, or active run id.
- Allocates an unused loopback port (or uses `--port <port>` if that port is free) and starts `node dist-server/index.js --k3-verify-run=$RUN_ID` detached with `PORT=<port>` and `DATABASE_PATH=<scratch app.db>`.
- Waits up to 30 seconds for usable readiness, not just `/api/health`: `/api/me` must resolve seeded user `user-1` (`Alex Morgan`) with `org-a` as `uploader` and `org-b` as `viewer`; `GET /api/orgs/org-a/documents` must return 200 and be empty on initial launch; `GET /api/orgs/org-b/documents` must return 200 with exactly the seeded `sample-welcome.txt` (`doc-sample-org-b`); downloading that sample through `/api/orgs/org-b/documents/doc-sample-org-b` must return the seeded bytes with `Content-Disposition: attachment` and `X-Content-Type-Options: nosniff`; and the fresh scratch database must contain 1 user, 2 organisations, 2 memberships and 1 sample document.
- Writes `test-results/pstack-verification/evidence/$RUN_ID/launch.json` and a run state file at `test-results/pstack-verification/state/$RUN_ID.json`. The JSON printed to stdout includes `ok`, `pid`, `port`, `baseUrl`, `dbPath`, `evidenceDir`, `readiness` and `dbCheck`.

If launch fails, it kills only the process it started, removes that run's scratch directory and state file, retains `launch.json` plus any server log under evidence, and exits non-zero. Do not reuse the failed run id; launch a new one after fixing the cause, or run `cleanup --run-id "$RUN_ID"` to be certain nothing is stranded.

Teardown is always `cleanup --run-id "$RUN_ID"` from the Cleanup section. Each run gets its own port and scratch database, so two verification runs can run side by side with different run ids. Never launch or drive the default `./data/app.db`, the dev server on port 3001, the Playwright E2E server on port 3101 (`test-results/e2e.db`), or any instance this run did not start.

## Doctor

Run this read-only check first whenever anything looks off, and always before driving:

```sh
set -o pipefail
node .cursor/skills/verify-k3-document-portal/helpers/verify-k3.mjs doctor --run-id "$RUN_ID" | tee "test-results/pstack-verification/evidence/$RUN_ID/doctor.json"
```

`doctor` writes nothing and requires all checks to pass (exit code 0):

- Launch state exists and is marked ready.
- The recorded PID is alive, its command line contains the unique `--k3-verify-run=$RUN_ID` token, and the recorded port is owned by that same PID.
- `dist/index.html` and `dist-server/index.js` exist and current git `HEAD` matches the commit recorded at launch, so a stale build or moved checkout is rejected.
- `GET /` serves the production HTML shell and its built `/assets/index-*.js` bundle returns 200 JavaScript.
- The scratch SQLite file is readable and still has the idempotent seed counts (1 user, 2 organisations, 2 memberships, 1 sample document) and the exact seeded memberships.
- Seeded API usability passes (user, roles, Organisation B sample list, attachment/nosniff sample bytes) and the document IDs listed by the API match the rows in the scratch database.

If doctor fails, do not drive. Inspect its JSON checks and `test-results/pstack-verification/evidence/$RUN_ID/launch.json`; clean up the run and launch a fresh run id.

## Drive

Drive one feature or all mapped features with real Chromium through `@playwright/test`:

```sh
node .cursor/skills/verify-k3-document-portal/helpers/verify-k3.mjs drive --run-id "$RUN_ID" --feature org-switch
node .cursor/skills/verify-k3-document-portal/helpers/verify-k3.mjs drive --run-id "$RUN_ID" --feature uploader-upload
node .cursor/skills/verify-k3-document-portal/helpers/verify-k3.mjs drive --run-id "$RUN_ID" --feature viewer-readonly
node .cursor/skills/verify-k3-document-portal/helpers/verify-k3.mjs drive --run-id "$RUN_ID" --feature safe-download
node .cursor/skills/verify-k3-document-portal/helpers/verify-k3.mjs drive --run-id "$RUN_ID" --feature upload-failure

# Complete proof in dependency order: org-switch, uploader-upload, viewer-readonly,
# safe-download, upload-failure. uploader-upload includes a real server restart.
node .cursor/skills/verify-k3-document-portal/helpers/verify-k3.mjs drive --run-id "$RUN_ID" --feature all
```

Each invocation starts Chromium headless against the launched `baseUrl`, signs in through the seeded server stub (there is no login form), waits for the app identity and selected organisation, and writes `drive-<feature>.json` plus screenshots, ARIA/text snapshots, HTTP summaries, DB snapshots and downloaded bytes under the retained evidence directory. It never opens devtools, sets localStorage, injects cookies, calls test-only routes, or mocks network responses.

Feature map (read the matching file in `features/` before driving):

| Feature id | User-facing feature | Feature file |
| --- | --- | --- |
| `org-switch` | Organisation/role switching and isolated document lists | [`features/organisation-switching.md`](features/organisation-switching.md) |
| `uploader-upload` | Uploader success, list refresh, and fresh-process restart persistence | [`features/uploader-upload.md`](features/uploader-upload.md) |
| `viewer-readonly` | Viewer read-only UI and direct server rejection of viewer uploads | [`features/viewer-readonly.md`](features/viewer-readonly.md) |
| `safe-download` | Safe attachment downloads and cross-organisation 404 behaviour | [`features/safe-download.md`](features/safe-download.md) |
| `upload-failure` | Invalid upload error states with no stored side effects | [`features/upload-failure.md`](features/upload-failure.md) |

Actual UI handles used by the flows (prefer these over CSS or DOM position):

- Identity: `[data-testid="signed-in-user"]` reads `Signed in as Alex Morgan`.
- Organisation context: `[data-testid="current-organisation"]`, `[data-testid="current-role"]` (`Role: Uploader` or `Role: Viewer`), buttons `[data-testid="org-switch-org-a"]` and `[data-testid="org-switch-org-b"]` with `aria-pressed`.
- Upload controls: `[data-testid="upload-form"]`, file input `[data-testid="document-file-input"]` (label `Choose document file`), submit `[data-testid="upload-button"]` (accessible name `Upload document`, changes to `Uploading...` while pending). The form exists only when the selected organisation role is `uploader`.
- Viewer state: `[data-testid="viewer-notice"]` contains `Read-only access` and the organisation name; `upload-form`, `upload-button` and `document-file-input` are absent.
- Upload result: `[data-testid="upload-status"]` has `data-status="pending|success|error"`, `role="status|alert"`. The element is absent while idle and is cleared when the organisation changes. Success text is `Uploaded "<name>" to <organisation>.`; failure text starts `Upload failed: ` followed by the server error.
- Document list: `[data-testid="document-list"]` with rows `[data-testid="document-row-<documentId>"]`, download links `[data-testid="document-download-<documentId>"]` (`aria-label="Download <originalName>"`, `href="/api/orgs/<orgId>/documents/<documentId>"`). Empty and error states are `[data-testid="documents-empty"]` and `[data-testid="documents-error"]`; wait for the list, empty or error state to be visible after switching organisations.

Behaviour of each drive command:

- `org-switch`: starts on Organisation A (the app always selects `org-a` first), verifies uploader controls and list isolation, switches to Organisation B, verifies viewer role/read-only state and sample-only list, switches back, and confirms non-member `/api/orgs/org-c/documents` GET/POST return 403.
- `uploader-upload`: selects a unique synthetic `.txt` (`text/plain`) in Organisation A using the real file input, clicks Upload, records the 201 response, success alert, refreshed list row and download href, checks the SQLite row and content SHA-256, checks Organisation B isolation and cross-organisation 404s, then closes the browser, stops only this run's PID, starts a fresh server process on the same database and a new free port, and verifies the UI, API, database and downloaded bytes still contain the upload with idempotent seed counts.
- `viewer-readonly`: switches to Organisation B, checks the read-only notice and absence of upload controls, sends a direct multipart `POST /api/orgs/org-b/documents` (bypassing the hidden UI) and requires 403 `{"error":"Uploading requires the uploader role."}`, then confirms the list and database rows are unchanged.
- `safe-download`: downloads the seeded Organisation B sample and an Organisation A text document through the actual download links, captures the browser download events and saved bytes under evidence, checks scoped HTTP attachment/nosniff/no-store headers and exact bytes, checks both cross-organisation lookups return 404 with the same generic body as a missing document, and confirms downloads do not mutate the database. When run standalone it seeds its Organisation A fixture through the public upload API; in `--feature all` it reuses the document uploaded in `uploader-upload`.
- `upload-failure`: selects a disallowed `.exe` (`application/octet-stream`) and then a MIME/extension mismatch (`.pdf` declared `text/plain`) in Organisation A, requires 400 responses, error alert (`data-status="error"`, `role="alert"`), no new list row, re-enabled upload button, and identical database/API documents before and after.

`drive` exits 0 only when every assertion passes. On failure it writes a failed `drive-<feature>.json` with error, steps, passed assertions and a best-effort failure screenshot, exits non-zero, and leaves the server running for inspection. Always run cleanup after a failed drive. If the failure is a product defect, report it precisely; do not edit product code or weaken assertions from this skill. `uploader-upload` updates the run state with the restarted PID, port and base URL; later drive, doctor, restart and cleanup commands read that state. Shapes are described in `features/`; if a mapped path is unreachable, report the attempted command and unmet precondition rather than claiming success through another path.

## Evidence

Retained proof lives under `test-results/pstack-verification/evidence/$RUN_ID/` (gitignored). The helper creates and keeps it; `cleanup` never deletes it.

- `launch.json`, `launch-build.log`: build result, commit, PID/port, scratch DB path, usable readiness checks and DB seed checks.
- `doctor.json`: saved by the `tee` command above (read-only doctor output).
- `drive-<feature>.json` and `drive-all.json`: machine-readable status, timestamps, action steps, every assertion with observed details, scoped API response codes/bodies, recorded browser `/api/` network responses, and artifact references.
- `screenshots/*.png`, `aria/*.yml`, `text/*.txt`: action-and-result captures (for example initial uploader state, after switching to viewer, upload success with refreshed list, invalid-upload error and after-restart persistence).
- `db/*.json`: read-only snapshots of scratch SQLite rows/metadata, content lengths and content SHA-256 hashes before and after mutations.
- `http/*.json`: scoped HTTP summaries for direct viewer POST 403, upload responses, downloads with security headers, and cross-organisation 404s.
- `downloads/*.txt`: exact bytes saved from real browser download events.
- `restart.json` / `restart-<n>.json`: process stop/start details, new PID/port, readiness and post-restart idempotent seed check.
- `server-logs/*.log`: copied from scratch at cleanup so logs survive teardown.
- `cleanup-receipt.json`: stopped PID, removed scratch/state paths, retained log paths, and the post-cleanup evidence file inventory with `proofArtifactsPreserved: true`.

Proof standards: drive the real user path and capture both the action and the resulting visible state; verify the matching server/database side effect (HTTP status/headers/bytes and SQLite row/hash/counts) alongside UI assertions; distinguish success from failure states; never report a skipped path as verified through another path. Only synthetic data is used. `pnpm test:e2e` uses Playwright's default `test-results/` output directory and deletes its contents at the start of a run, so do not run `pnpm test:e2e` after capturing proof in `test-results/pstack-verification/` unless you preserve/copy the evidence elsewhere first; use the verification helper for re-checks instead.

## Cleanup

Always run cleanup after a verification run, including after failures or interrupted drives:

```sh
node .cursor/skills/verify-k3-document-portal/helpers/verify-k3.mjs cleanup --run-id "$RUN_ID"
```

Cleanup only touches resources created for that run id:

- Reads the recorded PID from `state/$RUN_ID.json` and stops only that PID and only after confirming it is ours (its command line contains `--k3-verify-run=$RUN_ID` and/or it owns the recorded port). It never kills by process name. If the PID is alive but cannot be confirmed as this run's server, cleanup refuses to kill it, reports a warning and exits non-zero.
- Copies `scratch/$RUN_ID/*.log` into `evidence/$RUN_ID/server-logs/`.
- Removes `scratch/$RUN_ID/` (scratch SQLite database, journals and server logs) and `state/$RUN_ID.json`; removes an empty state directory.
- Keeps `evidence/$RUN_ID/` untouched, writes `evidence/$RUN_ID/cleanup-receipt.json`, and prints a receipt whose `evidenceRetained` and `proofArtifactsPreserved` must both be true.

Confirm the proof survived cleanup before reporting:

```sh
ls -la "test-results/pstack-verification/evidence/$RUN_ID"
cat "test-results/pstack-verification/evidence/$RUN_ID/cleanup-receipt.json"
test ! -e "test-results/pstack-verification/scratch/$RUN_ID" && echo "scratch removed"
test ! -e "test-results/pstack-verification/state/$RUN_ID.json" && echo "state removed"
```

Never remove evidence during cleanup; it is ignored by git and must not be committed.

## Helpers

All helpers live under `.cursor/skills/verify-k3-document-portal/helpers/` and are invoked from the repository root with `node` (no global install):

- [`helpers/verify-k3.mjs`](helpers/verify-k3.mjs): executable CLI entry point with subcommands `launch`, `doctor`, `drive`, `restart`, `cleanup`, `features` and `help`. `--help` prints command usage; `features` lists drive ids and feature files. `launch` accepts optional `--port <port>` and `--skip-build` (reuse an already-fresh `pnpm build`). `drive` requires `--feature <id|all>`. `restart` manually stops and starts the recorded server on the same scratch database and writes `restart.json`; `drive --feature uploader-upload` calls the same restart internally. All commands accept `--run-id <id>` or `K3_VERIFY_RUN_ID`.
- [`helpers/common.mjs`](helpers/common.mjs): launch/readiness, doctor, process ownership (PID, unique command-line token, listening-port check), scoped HTTP checks, read-only SQLite snapshots, restart and cleanup. Cleanup and readiness never modify evidence.
- [`helpers/drive.mjs`](helpers/drive.mjs): Playwright feature flows, actual selectors, assertion recording, screenshots/ARIA/text capture, browser download capture, direct scoped HTTP checks and database side-effect snapshots.

Example manual inspection between drive steps:

```sh
node .cursor/skills/verify-k3-document-portal/helpers/verify-k3.mjs doctor --run-id "$RUN_ID"
cat "test-results/pstack-verification/evidence/$RUN_ID/drive-all.json"
```

If product behavior changes, use the maintenance workflow (the pstack `maintain-verification-skill` process) to re-audit this map and helpers; the feature files under `features/` are the maintained verification source.
