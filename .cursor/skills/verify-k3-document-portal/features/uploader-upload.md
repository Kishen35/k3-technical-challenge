# Uploader upload, list refresh and restart persistence

An Uploader in Organisation A can choose a synthetic text document, upload it, see a success state and refreshed list, and rely on the document remaining listed with identical bytes after a genuine fresh server process restart on the same database.

## Sub-features

- `upload-select` selects a synthetic `.txt` (`text/plain`) file through the uploader file input.
- `upload-submit` sends multipart `POST /api/orgs/org-a/documents` and returns 201 metadata.
- `upload-success-state` shows the success alert and the new row without a manual page reload.
- `upload-side-effects` stores metadata and exact bytes in Organisation A's SQLite rows and scoped download route while keeping Organisation B isolated and cross-organisation lookups 404.
- `upload-persist-restart` restarts a fresh server process on the same scratch database and keeps the upload listed/downloadable with idempotent seed counts.

## How to get to it (user POV)

- Open the app at `/`; it starts on Organisation A with the `Upload document` form.
- Choose a file with the `Choose document file` input and select `Upload document`.
- Observe the success status and the document row in the `Organisation A documents` list.
- After a server restart, reload `/` in Organisation A and find the same document row and downloadable bytes.

## Driving it with verify-k3

Preconditions:

- A fresh, usable launch exists for `$RUN_ID`; `doctor --run-id "$RUN_ID"` passes.
- Organisation A is selected and the user has the Uploader role there.
- The file is synthetic, uses an allowed extension/MIME pair (the flow uses `.txt` with `text/plain`), and is under 5 MiB.

- **Choose and upload the file.** Run `node .cursor/skills/verify-k3-document-portal/helpers/verify-k3.mjs drive --run-id "$RUN_ID" --feature uploader-upload`. The flow uses `[data-testid="document-file-input"]` with a unique `verify-upload-<timestamp>.txt` (`text/plain`, synthetic content), captures `screenshots/uploader-upload-01-file-selected.png`, then clicks `[data-testid="upload-button"]` while waiting for `POST /api/orgs/org-a/documents`. The response is `201` with `document.originalName`, `mimeType: "text/plain"`, `sizeBytes`, `uploadedBy: "user-1"` and an id. Evidence: `http/uploader-before-lists.json`, `http/uploader-after-lists.json`, `drive-uploader-upload.json`.
- **Confirm the success state and refreshed list.** `[data-testid="upload-status"]` has `data-status="success"`, `role="status"`, and text `Uploaded "<name>" to Organisation A.`; `[data-testid="document-row-<id>"]` is visible without navigating/reloading, contains the filename, `text/plain` and byte size, its `[data-testid="document-download-<id>"]` href is `/api/orgs/org-a/documents/<id>`, and `sample-welcome.txt` is absent from the Organisation A list. Evidence: `screenshots/uploader-upload-02-success-list-refreshed.png`, `data/uploader-upload-ui-after-success.json`, browser `/api/` responses in `drive-uploader-upload.json`.
- **Confirm database, byte and isolation side effects.** `db/uploader-upload-after-upload.json` compared with `db/uploader-upload-before.json` shows exactly one new Organisation A row with matching filename, MIME type, size, uploader, content length and content SHA-256; Organisation B remains one sample row. `GET /api/orgs/org-a/documents` includes the document; `GET /api/orgs/org-b/documents` does not. `GET /api/orgs/org-a/documents/<id>` returns `200`, `Content-Type: text/plain`, `Content-Disposition: attachment; filename="<name>"`, `X-Content-Type-Options: nosniff` and exact uploaded bytes. `GET /api/orgs/org-b/documents/<id>` and `GET /api/orgs/org-a/documents/doc-sample-org-b` both return `404` `{"error":"Document not found."}`. Evidence: `http/uploader-download.json`, `http/uploader-cross-org-404.json`.
- **Confirm visible list isolation.** The flow clicks `[data-testid="org-switch-org-b"]`, sees `doc-sample-org-b` and not the uploaded filename (`screenshots/uploader-upload-03-org-b-isolated.png`), then switches back to Organisation A and sees the uploaded row again.
- **Prove fresh-process restart persistence.** The flow closes Chromium, stops only the recorded server PID, starts a fresh `node dist-server/index.js --k3-verify-run=$RUN_ID` on the same scratch `DATABASE_PATH` and a new free port, and waits for usable readiness. `restart-1.json` / `restart.json` show a new PID, stop/start details, readiness and DB counts (1 user, 2 organisations, 2 memberships, 1 sample). A new Chromium session at `/` in Organisation A shows the uploaded row (`screenshots/uploader-upload-04-after-restart.png`, `data/uploader-ui-after-restart.json`); `db/uploader-upload-after-restart.json` still has the row and content SHA-256; `/api/orgs/org-a/documents` lists it; Organisation B still has exactly one sample; downloading returns identical bytes (`http/uploader-after-restart.json`).

## Gotchas

- The upload button is disabled and shows `Uploading...` while the request is pending; wait for the upload response and the visible row, not just the alert.
- The success alert is cleared when switching organisations and is not shown after a page reload/restart; after restart prove the persisted row, API and bytes instead.
- The file input resets after a successful upload and on organisation switch.
- The server enforces the allowlist (PDF, TXT, PNG, JPEG) with matching MIME type/extension and a 5 MiB limit; a `.txt` file must be sent as `text/plain`, not `application/octet-stream`.
- `uploader-upload` changes the live run to a new PID and port on the same scratch database; later helper commands read the updated state automatically, but do not run `doctor`/`drive` against the old port manually.
- `pnpm test:e2e` also exercises the existing Playwright upload journey on port 3101, but that is separate from this isolated live proof.
- Downloaded/uploaded proof files and the scratch database are synthetic and must never be committed.
