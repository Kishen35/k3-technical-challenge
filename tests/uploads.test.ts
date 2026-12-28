import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ORG_A_ID } from "../server/db.js";
import { MAX_UPLOAD_BYTES } from "../server/uploads.js";
import {
  type TestContext,
  closeTestContext,
  countDocuments,
  createTestContext,
} from "./helpers.js";

const SMALL_TEXT_BYTES = Buffer.from("synthetic notes\n", "utf8");

describe("upload validation and hygiene", () => {
  let ctx: TestContext;

  beforeEach(() => {
    ctx = createTestContext();
  });

  afterEach(() => {
    closeTestContext(ctx);
  });

  it.each([
    { filename: "notes.txt", contentType: "text/plain; charset=utf-8", expected: "text/plain" },
    { filename: "REPORT.PDF", contentType: "application/pdf", expected: "application/pdf" },
    { filename: "diagram.png", contentType: "image/png", expected: "image/png" },
    { filename: "photo.jpg", contentType: "image/jpeg", expected: "image/jpeg" },
    { filename: "photo.jpeg", contentType: "image/jpeg", expected: "image/jpeg" },
  ])("accepts an allowed upload: $filename", async ({ filename, contentType, expected }) => {
    const response = await request(ctx.app)
      .post(`/api/orgs/${ORG_A_ID}/documents`)
      .attach("file", SMALL_TEXT_BYTES, { filename, contentType })
      .expect(201);

    expect(response.body.document).toMatchObject({
      originalName: filename,
      mimeType: expected,
      sizeBytes: SMALL_TEXT_BYTES.length,
    });
  });

  it("rejects a disallowed MIME type and stores nothing", async () => {
    const before = countDocuments(ctx.db);
    const response = await request(ctx.app)
      .post(`/api/orgs/${ORG_A_ID}/documents`)
      .attach("file", SMALL_TEXT_BYTES, {
        filename: "malware.exe",
        contentType: "application/x-msdownload",
      })
      .expect(400);

    expect(response.body.error).toMatch(/unsupported file type/i);
    expect(countDocuments(ctx.db)).toBe(before);
  });

  it("rejects a MIME type that does not match the file extension", async () => {
    const before = countDocuments(ctx.db);
    const response = await request(ctx.app)
      .post(`/api/orgs/${ORG_A_ID}/documents`)
      .attach("file", SMALL_TEXT_BYTES, {
        filename: "pretend.pdf",
        contentType: "text/plain",
      })
      .expect(400);

    expect(response.body.error).toMatch(/extension does not match/i);
    expect(countDocuments(ctx.db)).toBe(before);

    const wrongImage = await request(ctx.app)
      .post(`/api/orgs/${ORG_A_ID}/documents`)
      .attach("file", SMALL_TEXT_BYTES, {
        filename: "image.png",
        contentType: "image/jpeg",
      })
      .expect(400);
    expect(wrongImage.body.error).toMatch(/extension does not match/i);
    expect(countDocuments(ctx.db)).toBe(before);
  });

  it("rejects files larger than 5 MiB", async () => {
    const before = countDocuments(ctx.db);
    const oversized = Buffer.alloc(MAX_UPLOAD_BYTES + 1, 0x61);

    const response = await request(ctx.app)
      .post(`/api/orgs/${ORG_A_ID}/documents`)
      .attach("file", oversized, {
        filename: "too-large.txt",
        contentType: "text/plain",
      })
      .expect(413);

    expect(response.body).toEqual({ error: "File exceeds the 5 MiB upload limit." });
    expect(countDocuments(ctx.db)).toBe(before);
  });

  it("rejects a missing or wrongly named file field", async () => {
    const missing = await request(ctx.app).post(`/api/orgs/${ORG_A_ID}/documents`).expect(400);
    expect(missing.body).toEqual({
      error: "A file upload is required in the 'file' field.",
    });

    const wrongField = await request(ctx.app)
      .post(`/api/orgs/${ORG_A_ID}/documents`)
      .attach("document", SMALL_TEXT_BYTES, {
        filename: "notes.txt",
        contentType: "text/plain",
      })
      .expect(400);
    expect(wrongField.body).toEqual({
      error: "Upload must contain a single file in the 'file' field.",
    });
  });

  it("treats the original name as display data and strips path components", async () => {
    const response = await request(ctx.app)
      .post(`/api/orgs/${ORG_A_ID}/documents`)
      .attach("file", SMALL_TEXT_BYTES, {
        filename: "../../evil.txt",
        contentType: "text/plain",
      })
      .expect(201);

    expect(response.body.document.originalName).toBe("evil.txt");

    const list = await request(ctx.app).get(`/api/orgs/${ORG_A_ID}/documents`).expect(200);
    expect(list.body.documents[0].originalName).toBe("evil.txt");
  });
});
