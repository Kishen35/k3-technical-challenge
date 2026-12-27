# Upload failure states without side effects

An Uploader who selects a disallowed file type or a file whose MIME type does not match its extension sees a clear error alert from the server, the upload controls recover, and no document row or database document is created.

## Sub-features

- `failure-disallowed-type` rejects a `.exe` (`application/octet-stream`) upload with 400 and the allowlist message.
- `failure-mime-mismatch` rejects a `.pdf` declared as `text/plain` with 400 and the extension-mismatch message.
- `failure-ui-alert` shows `[data-testid="upload-status"]` with `data-status="error"`, `role="alert"`, text prefixed `Upload failed: ` and the server reason, and re-enables Upload document.
- `failure-no-side-effects` leaves the Organisation A list, SQLite documents and Organisation B seed unchanged.

## How to get to it (user POV)

- Open `/` in Organisation A as Uploader and choose a disallowed file (for example `.exe` or a mismatched extension/MIME pair) with `Choose document file`.
- Choose `Upload document` and read the error alert; confirm the document does not join the list.

## Driving it with verify-k3

Preconditions:

- A fresh, usable launch exists for `$RUN_ID`; `doctor --run-id "$RUN_ID"` passes.
- Organisation A is selected and the seeded user is an Uploader there.

- **Drive the disallowed-type failure.** Run `node .cursor/skills/verify-k3-document-portal/helpers/verify-k3.mjs drive --run-id "$RUN_ID" --feature upload-failure`. The flow selects `verify-invalid-<timestamp>.exe` (`application/octet-stream`) in `[data-testid="document-file-input"]` and clicks `[data-testid="upload-button"]`. `POST /api/orgs/org-a/documents` returns `400` with `{"error":"Unsupported file type. Allowed types are PDF, TXT, PNG and JPEG."}`. `[data-testid="upload-status"]` has `data-status="error"`, `role="alert"`, text `Upload failed: Unsupported file type. Allowed types are PDF, TXT, PNG and JPEG.`; `current-organisation` stays `Organisation A`, `current-role` stays `Role: Uploader`, `upload-button` is enabled, and the list has no invalid filename. Evidence: `screenshots/upload-failure-01-file-selected.png`, `screenshots/upload-failure-02-server-error-state.png`, `data/upload-failure-ui-after-invalid-exe.json`, `http/upload-failure-invalid-exe.json`.
- **Drive the MIME/extension mismatch failure.** The flow selects `verify-mismatch-<timestamp>.pdf` declared as `text/plain`, clicks Upload, and requires `400` with `{"error":"File extension does not match the declared file type."}`. The error alert updates with `Upload failed: File extension does not match the declared file type.`, the upload button is enabled again, and neither invalid filename is in the list. Evidence: `screenshots/upload-failure-03-mismatch-error-state.png`, `data/upload-failure-ui-after-mismatch.json`, `http/upload-failure-mismatch.json`.
- **Confirm no side effects.** `db/upload-failure-before.json` and `db/upload-failure-after.json` have identical documents/sha256/counts and no rejected filenames; `GET /api/orgs/org-a/documents` before and after is identical (`http/upload-failure-after-list.json`).

## Gotchas

- Error alerts are the same `[data-testid="upload-status"]` element family as success; assert `data-status="error"`, `role="alert"` and the exact server reason, not only that an alert exists.
- The server message is appended after `Upload failed: `; compare against the real response error rather than a hard-coded guess if the allowlist changes.
- File input selection and upload status are cleared on organisation switch and after success; start each failure from Organisation A with the list settled.
- A 5 MiB oversize rejection (413) is covered by the existing Vitest upload tests (`tests/uploads.test.ts`); this live browser flow covers the two 400 UI failure paths and does not claim live 413 coverage.
- Rejected attempts must not appear in the list or database; do not accept the alert alone as proof.
