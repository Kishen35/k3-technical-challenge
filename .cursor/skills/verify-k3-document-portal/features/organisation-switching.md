# Organisation and role switching with list isolation

Organisation switching lets a signed-in seeded user change between Organisation A (Uploader) and Organisation B (Viewer), see only the selected organisation's documents, and get role-appropriate upload controls. The server also rejects requests for organisations the user does not belong to.

## Sub-features

- `org-default` opens the app on Organisation A with the Uploader role and upload form.
- `org-switch-b` switches to Organisation B, shows Viewer role/read-only controls, and lists only the seeded sample document.
- `org-switch-a-return` switches back to Organisation A, restores uploader controls, and hides Organisation B documents.
- `org-list-isolation` keeps each organisation's document list independent in both UI and API.
- `org-non-member-reject` rejects list and upload requests for an organisation the user does not belong to with 403.

## How to get to it (user POV)

- Open `http://127.0.0.1:<run-port>/` in the launched app; it selects Organisation A first.
- Choose the `Organisation A` or `Organisation B` button in the `Switch organisation` group.
- Call `GET` or `POST /api/orgs/org-c/documents` directly as a non-member organisation (for the server-side rejection check).

## Driving it with verify-k3

Preconditions:

- A fresh, usable launch exists for `$RUN_ID`; `doctor --run-id "$RUN_ID"` passes.
- The scratch database has the baseline seed (Organisation A empty at launch, Organisation B with `sample-welcome.txt`).

- **Inspect initial Organisation A state.** Run `node .cursor/skills/verify-k3-document-portal/helpers/verify-k3.mjs drive --run-id "$RUN_ID" --feature org-switch`. The flow opens `/`, requires `[data-testid="signed-in-user"]` = `Signed in as Alex Morgan`, `[data-testid="current-organisation"]` = `Organisation A`, `[data-testid="current-role"]` = `Role: Uploader`, visible `upload-form`/`upload-button`/`document-file-input`, no `viewer-notice`, and Organisation A rows matching `GET /api/orgs/org-a/documents` with the sample absent. Evidence: `screenshots/org-switch-01-org-a-uploader.png`, `data/org-switch-ui-initial.json`.
- **Switch to Organisation B.** The flow clicks `[data-testid="org-switch-org-b"]`. `current-organisation` becomes `Organisation B`, `current-role` becomes `Role: Viewer`, `aria-pressed` flips on the two switch buttons, `[data-testid="viewer-notice"]` shows read-only Viewer text for Organisation B, `upload-form`/`upload-button`/`document-file-input` and the `Upload document` button are absent, and the list shows exactly the Organisation B API documents including `[data-testid="document-row-doc-sample-org-b"]` with download href `/api/orgs/org-b/documents/doc-sample-org-b`. Any Organisation A document is absent. Evidence: `screenshots/org-switch-02-org-b-viewer.png`, `data/org-switch-ui-org-b.json`.
- **Switch back to Organisation A.** The flow clicks `[data-testid="org-switch-org-a"]`. `current-organisation` is `Organisation A`, `current-role` is `Role: Uploader`, the upload form returns, `viewer-notice` disappears, and the list again matches the Organisation A API with `sample-welcome.txt` absent. Evidence: `screenshots/org-switch-03-org-a-return.png`, `data/org-switch-ui-org-a-return.json`.
- **Confirm non-member rejection.** The flow calls `GET /api/orgs/org-c/documents` and a multipart `POST /api/orgs/org-c/documents`. Both return `403` with `{"error":"Forbidden"}`. Evidence: `http/org-switch-non-member.json`.
- **Proof.** `drive-org-switch.json` status must be `passed` with all assertions true, and the initial/API list evidence in `http/org-switch-initial-lists.json` must show the expected seed isolation.

## Gotchas

- The app always selects `org-a` on load; wait for `current-organisation` and a visible list/empty/error state before reading rows.
- Organisation A may legitimately contain uploaded documents if the feature is driven after `uploader-upload`; assert UI lists match the scoped API lists and isolate by organisation rather than assuming Organisation A is always empty.
- The Organisation B sample-only assertion is about the seeded isolated database; do not point this at a non-empty shared database.
- Hiding UI controls is not security proof; the direct non-member 403 checks here and the direct viewer POST check in `viewer-readonly.md` cover the server boundary.
- Switching organisations clears file selection and upload status; do not carry upload alert state across a switch.
