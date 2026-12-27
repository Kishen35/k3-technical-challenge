# Safe downloads and cross-organisation 404 isolation

A signed-in user can download documents only through their organisation's scoped route as attachment bytes with protective headers, and a document ID from another organisation is indistinguishable from a missing document.

## Sub-features

- `download-seeded-sample` downloads Organisation B's `sample-welcome.txt` via the UI link and scoped route with exact seed bytes.
- `download-uploaded-fixture` downloads an Organisation A uploaded text document via the UI link and scoped route with exact uploaded bytes.
- `download-headers` requires `Content-Disposition: attachment`, `X-Content-Type-Options: nosniff` (and `Cache-Control: no-store` on the sample route).
- `download-cross-org-404` returns 404 with the same generic body for cross-organisation document IDs as for a missing document, in both directions.
- `download-no-mutation` confirms downloads leave SQLite documents/counts unchanged.

## How to get to it (user POV)

- Open `/`, switch to `Organisation B`, and choose the `Download` link for `sample-welcome.txt`.
- Switch to `Organisation A` and choose the `Download` link for an uploaded Organisation A document.
- Request `/api/orgs/org-b/documents/<org-a-document-id>` and `/api/orgs/org-a/documents/doc-sample-org-b` directly to verify cross-organisation 404 behaviour.

## Driving it with verify-k3

Preconditions:

- A fresh, usable launch exists for `$RUN_ID`; `doctor --run-id "$RUN_ID"` passes.
- Organisation B contains the seeded `sample-welcome.txt`.
- Organisation A has a downloadable text document. In `drive --feature all`, the flow reuses the document uploaded by `uploader-upload`; when driven standalone, the flow creates a unique synthetic `.txt` fixture through the public `POST /api/orgs/org-a/documents` route and records that setup.

- **Download seeded sample in Organisation B.** Run `node .cursor/skills/verify-k3-document-portal/helpers/verify-k3.mjs drive --run-id "$RUN_ID" --feature safe-download`. The flow connects the fixture if needed, switches with `[data-testid="org-switch-org-b"]`, and clicks `[data-testid="document-download-doc-sample-org-b"]` while waiting for the browser download event. The suggested filename is `sample-welcome.txt`, download failure is null, and `downloads/org-b-seeded-sample-welcome.txt` matches the seeded bytes. Evidence: `screenshots/safe-download-01-org-b-sample.png`, `drive-safe-download.json`.
- **Verify scoped sample route headers and bytes.** `GET /api/orgs/org-b/documents/doc-sample-org-b` returns `200`, `text/plain`, `Content-Disposition: attachment; filename="sample-welcome.txt"`, `X-Content-Type-Options: nosniff`, `Cache-Control: no-store`, and exact seed bytes. Evidence: `http/safe-download-org-b-sample.json`.
- **Download Organisation A document.** The flow switches with `[data-testid="org-switch-org-a"]`, confirms the Organisation A row and absence of `sample-welcome.txt`, captures `screenshots/safe-download-02-org-a-document.png`, and clicks `[data-testid="document-download-<id>"]`. The browser download filename matches the document and `downloads/org-a-uploaded-fixture.txt` matches the uploaded bytes/SHA-256. The scoped `GET /api/orgs/org-a/documents/<id>` returns `200`, text/plain, `attachment; filename="<name>"`, `nosniff`, and exact bytes. Evidence: `http/safe-download-org-a-fixture.json`.
- **Test cross-organisation 404s through scoped routes.** `GET /api/orgs/org-b/documents/<org-a-document-id>`, `GET /api/orgs/org-a/documents/doc-sample-org-b` and `GET /api/orgs/org-b/documents/missing-$RUN_ID` all return `404` with identical `{"error":"Document not found."}` bodies. Evidence: `http/safe-download-cross-org-404.json`.
- **Confirm downloads do not mutate data.** `db/safe-download-before.json` and `db/safe-download-after.json` have identical documents and counts.

## Gotchas

- Download links carry `Content-Disposition: attachment`, so clicking them triggers a browser download event rather than page navigation; Playwright contexts must accept downloads (the helper does).
- Do not prove bytes by filename or status alone. Compare saved browser download bytes, scoped HTTP response bytes and stored content SHA-256.
- Downloading must not be replaced with fetching the default `./data/app.db`; use only the launched base URL and scratch database.
- `safe-download` standalone adds one synthetic Organisation A fixture through the real upload API, so Organisation A is no longer empty; that setup is recorded in `http/safe-download-fixture-upload.json` and is not a test-only endpoint.
- Cross-organisation responses must use 404 (not 403/400) and the same body as a missing document so document existence is not leaked.
- Saved download artifacts live under `test-results/pstack-verification/evidence/$RUN_ID/downloads/`; never commit them.
