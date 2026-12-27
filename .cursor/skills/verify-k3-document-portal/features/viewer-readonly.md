# Viewer read-only state and rejected upload

In Organisation B the seeded user is a Viewer: the UI shows read-only guidance with no upload form, and the server independently rejects any upload attempt with 403 without storing a document.

## Sub-features

- `viewer-ui-readonly` shows the Viewer role, read-only notice, sample document list/download link and no upload controls.
- `viewer-direct-post-403` rejects a direct multipart `POST /api/orgs/org-b/documents` with 403 even though the UI hides the form.
- `viewer-no-side-effects` leaves Organisation B list and SQLite rows unchanged after the rejected upload.
- `viewer-return-uploader` switching back to Organisation A restores the Uploader upload form.

## How to get to it (user POV)

- Open `/` and choose `Organisation B` in the organisation switcher.
- Observe the `Role: Viewer` pill, the read-only notice, and the absence of upload controls.
- Attempt an upload directly to `POST /api/orgs/org-b/documents` to test server enforcement rather than UI hiding.

## Driving it with verify-k3

Preconditions:

- A fresh, usable launch exists for `$RUN_ID`; `doctor --run-id "$RUN_ID"` passes.
- The scratch database has the baseline seed and Organisation B has the `sample-welcome.txt` document.

- **Enter Organisation B as viewer.** Run `node .cursor/skills/verify-k3-document-portal/helpers/verify-k3.mjs drive --run-id "$RUN_ID" --feature viewer-readonly`. The flow switches with `[data-testid="org-switch-org-b"]`; `current-organisation` reads `Organisation B`, `current-role` reads `Role: Viewer`, and `[data-testid="viewer-notice"]` equals `Read-only access: you are a Viewer in Organisation B. You can view and download documents, but only Uploaders can upload.` Evidence: `screenshots/viewer-readonly-01-org-b-read-only.png`, `data/viewer-readonly-ui.json`.
- **Confirm upload controls are hidden.** `[data-testid="upload-form"]`, `upload-button`, `document-file-input` and the `Upload document` button all have count `0`; the sample row and `[data-testid="document-download-doc-sample-org-b"]` remain visible with href `/api/orgs/org-b/documents/doc-sample-org-b`.
- **Send a direct viewer POST outside the UI.** The flow sends a multipart `POST /api/orgs/org-b/documents` with a synthetic `viewer-blocked-<timestamp>.txt` (`text/plain`) while the page has no form. The response is `403` with `{"error":"Uploading requires the uploader role."}`. Evidence: `http/viewer-direct-post-403.json`.
- **Confirm no side effects.** `db/viewer-readonly-before.json` and `db/viewer-readonly-after-rejected-post.json` have identical documents/counts with no attempted filename; `GET /api/orgs/org-b/documents` is identical to before and contains only the sample (`http/viewer-after-list.json`). The UI still shows Viewer/read-only state with no alert and no attempted filename (`screenshots/viewer-readonly-02-after-server-403.png`, `data/viewer-readonly-ui-after-rejected-post.json`).
- **Return to uploader.** Clicking `[data-testid="org-switch-org-a"]` shows `Organisation A`, a visible `upload-form`, and no `viewer-notice`.

## Gotchas

- The UI hiding the upload form is only an affordance. The required proof is the direct HTTP POST returning 403; do not substitute a UI-only check.
- Do not use `POST /api/orgs/org-a/documents` for the rejection check; Organisation A is the Uploader organisation and should accept uploads.
- The rejected viewer response is generic role text and stores nothing, so the Organisation B list must remain length 1 (the seeded sample) and database totals must not increase.
- Read-only notice text includes the organisation name and role; assert its actual rendered content rather than only its visibility.
- The existing Vitest suite also checks that viewer POST is rejected before consuming an incomplete multipart body; this live flow covers the normal direct POST path.
