import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  ORG_A_ID,
  ORG_B_ID,
  SAMPLE_DOCUMENT_CONTENT,
  SAMPLE_DOCUMENT_CREATED_AT,
  SAMPLE_DOCUMENT_ID,
  SAMPLE_DOCUMENT_MIME_TYPE,
  SAMPLE_DOCUMENT_NAME,
  SEEDED_USER_ID,
} from "../server/db.js";
import {
  type TestContext,
  VALID_PDF_BYTES,
  closeTestContext,
  createTestContext,
  listen,
} from "./helpers.js";

describe("organisation document API", () => {
  let ctx: TestContext;

  beforeEach(() => {
    ctx = createTestContext();
  });

  afterEach(() => {
    closeTestContext(ctx);
  });

  it("returns the seeded sample document in Organisation B with its bytes", async () => {
    const list = await request(ctx.app).get(`/api/orgs/${ORG_B_ID}/documents`).expect(200);

    expect(list.body.documents).toEqual([
      {
        id: SAMPLE_DOCUMENT_ID,
        originalName: SAMPLE_DOCUMENT_NAME,
        mimeType: SAMPLE_DOCUMENT_MIME_TYPE,
        sizeBytes: SAMPLE_DOCUMENT_CONTENT.length,
        uploadedBy: SEEDED_USER_ID,
        createdAt: SAMPLE_DOCUMENT_CREATED_AT,
      },
    ]);
    expect(list.body.documents[0]).not.toHaveProperty("content");

    const server = await listen(ctx.app);
    try {
      const download = await fetch(
        `${server.baseUrl}/api/orgs/${ORG_B_ID}/documents/${SAMPLE_DOCUMENT_ID}`,
      );
      expect(download.status).toBe(200);
      expect(download.headers.get("content-type")).toBe("text/plain");
      expect(download.headers.get("content-disposition")).toMatch(
        /^attachment; filename="sample-welcome\.txt"/,
      );
      expect(download.headers.get("x-content-type-options")).toBe("nosniff");
      expect(Buffer.from(await download.arrayBuffer())).toEqual(SAMPLE_DOCUMENT_CONTENT);
    } finally {
      await server.close();
    }
  });

  it("lets an uploader upload, list and download a document in Organisation A", async () => {
    const initial = await request(ctx.app).get(`/api/orgs/${ORG_A_ID}/documents`).expect(200);
    expect(initial.body).toEqual({ documents: [] });

    const upload = await request(ctx.app)
      .post(`/api/orgs/${ORG_A_ID}/documents`)
      .attach("file", VALID_PDF_BYTES, {
        filename: "synthetic-report.pdf",
        contentType: "application/pdf",
      })
      .expect(201);

    expect(upload.body.document).toMatchObject({
      originalName: "synthetic-report.pdf",
      mimeType: "application/pdf",
      sizeBytes: VALID_PDF_BYTES.length,
      uploadedBy: SEEDED_USER_ID,
    });
    expect(typeof upload.body.document.id).toBe("string");
    expect(Number.isNaN(Date.parse(upload.body.document.createdAt))).toBe(false);
    expect(upload.body.document).not.toHaveProperty("content");

    const list = await request(ctx.app).get(`/api/orgs/${ORG_A_ID}/documents`).expect(200);
    expect(list.body).toEqual({ documents: [upload.body.document] });

    const server = await listen(ctx.app);
    try {
      const download = await fetch(
        `${server.baseUrl}/api/orgs/${ORG_A_ID}/documents/${upload.body.document.id}`,
      );
      expect(download.status).toBe(200);
      expect(download.headers.get("content-type")).toBe("application/pdf");
      expect(download.headers.get("content-disposition")).toMatch(
        /^attachment; filename="synthetic-report\.pdf"/,
      );
      expect(download.headers.get("x-content-type-options")).toBe("nosniff");
      expect(Buffer.from(await download.arrayBuffer())).toEqual(VALID_PDF_BYTES);
    } finally {
      await server.close();
    }
  });

  it("scopes document lookups by both id and organisation and returns 404 without leaking existence", async () => {
    const upload = await request(ctx.app)
      .post(`/api/orgs/${ORG_A_ID}/documents`)
      .attach("file", VALID_PDF_BYTES, {
        filename: "org-a-only.pdf",
        contentType: "application/pdf",
      })
      .expect(201);
    const orgADocumentId = upload.body.document.id as string;

    const orgBList = await request(ctx.app).get(`/api/orgs/${ORG_B_ID}/documents`).expect(200);
    expect(orgBList.body.documents.map((doc: { id: string }) => doc.id)).toEqual([
      SAMPLE_DOCUMENT_ID,
    ]);

    const crossOrgDownload = await request(ctx.app)
      .get(`/api/orgs/${ORG_B_ID}/documents/${orgADocumentId}`)
      .expect(404);
    const missingDownload = await request(ctx.app)
      .get(`/api/orgs/${ORG_B_ID}/documents/does-not-exist`)
      .expect(404);
    const sampleViaOrgA = await request(ctx.app)
      .get(`/api/orgs/${ORG_A_ID}/documents/${SAMPLE_DOCUMENT_ID}`)
      .expect(404);

    expect(crossOrgDownload.body).toEqual({ error: "Document not found." });
    expect(crossOrgDownload.body).toEqual(missingDownload.body);
    expect(sampleViaOrgA.body).toEqual(missingDownload.body);
  });

  it("ignores client-supplied organisation scope and uploader identity", async () => {
    const upload = await request(ctx.app)
      .post(`/api/orgs/${ORG_A_ID}/documents?orgId=${ORG_B_ID}`)
      .field("orgId", ORG_B_ID)
      .field("uploadedBy", "user-spoofed")
      .attach("file", VALID_PDF_BYTES, {
        filename: "scoped.pdf",
        contentType: "application/pdf",
      })
      .expect(201);

    expect(upload.body.document.uploadedBy).toBe(SEEDED_USER_ID);

    const orgADocs = await request(ctx.app).get(`/api/orgs/${ORG_A_ID}/documents`).expect(200);
    expect(orgADocs.body.documents.map((doc: { id: string }) => doc.id)).toContain(
      upload.body.document.id,
    );

    const orgBDocs = await request(ctx.app)
      .get(`/api/orgs/${ORG_B_ID}/documents?orgId=${ORG_A_ID}`)
      .expect(200);
    expect(orgBDocs.body.documents.map((doc: { id: string }) => doc.id)).toEqual([
      SAMPLE_DOCUMENT_ID,
    ]);
  });
});
