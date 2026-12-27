import http from "node:http";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  ORG_A_ID,
  ORG_A_NAME,
  ORG_B_ID,
  ORG_B_NAME,
  SAMPLE_DOCUMENT_ID,
  SEEDED_USER_ID,
  SEEDED_USER_NAME,
} from "../server/db.js";
import {
  type TestContext,
  VALID_PDF_BYTES,
  closeTestContext,
  countDocuments,
  createTestContext,
  listen,
} from "./helpers.js";

const NON_MEMBER_ORG_ID = "org-c";

describe("seeded auth and organisation authorisation", () => {
  let ctx: TestContext;

  beforeEach(() => {
    ctx = createTestContext();
    ctx.db
      .prepare("INSERT INTO organisations (id, name) VALUES (?, ?)")
      .run(NON_MEMBER_ORG_ID, "Organisation C");
  });

  afterEach(() => {
    closeTestContext(ctx);
  });

  it("returns the seeded user and their roles from /api/me", async () => {
    const response = await request(ctx.app).get("/api/me").expect(200);

    expect(response.body).toEqual({
      id: SEEDED_USER_ID,
      name: SEEDED_USER_NAME,
      organisations: [
        { id: ORG_A_ID, name: ORG_A_NAME, role: "uploader" },
        { id: ORG_B_ID, name: ORG_B_NAME, role: "viewer" },
      ],
    });
  });

  it("allows a viewer to list and download organisation documents", async () => {
    const list = await request(ctx.app).get(`/api/orgs/${ORG_B_ID}/documents`).expect(200);
    expect(list.body.documents.map((doc: { id: string }) => doc.id)).toContain(SAMPLE_DOCUMENT_ID);

    const server = await listen(ctx.app);
    try {
      const download = await fetch(
        `${server.baseUrl}/api/orgs/${ORG_B_ID}/documents/${SAMPLE_DOCUMENT_ID}`,
      );
      expect(download.status).toBe(200);
      expect(download.headers.get("content-disposition")).toMatch(/^attachment;/);
      expect(download.headers.get("x-content-type-options")).toBe("nosniff");
    } finally {
      await server.close();
    }
  });

  it("rejects an upload from a viewer with 403 and stores nothing", async () => {
    const before = countDocuments(ctx.db);

    const response = await request(ctx.app)
      .post(`/api/orgs/${ORG_B_ID}/documents`)
      .attach("file", VALID_PDF_BYTES, {
        filename: "viewer-upload.pdf",
        contentType: "application/pdf",
      })
      .expect(403);

    expect(response.body).toEqual({ error: "Uploading requires the uploader role." });
    expect(countDocuments(ctx.db)).toBe(before);
  });

  it("rejects a non-member on list, download and upload routes with 403", async () => {
    const before = countDocuments(ctx.db);

    const list = await request(ctx.app).get(`/api/orgs/${NON_MEMBER_ORG_ID}/documents`).expect(403);
    expect(list.body).toEqual({ error: "Forbidden" });

    const download = await request(ctx.app)
      .get(`/api/orgs/${NON_MEMBER_ORG_ID}/documents/${SAMPLE_DOCUMENT_ID}`)
      .expect(403);
    expect(download.body).toEqual({ error: "Forbidden" });

    const upload = await request(ctx.app)
      .post(`/api/orgs/${NON_MEMBER_ORG_ID}/documents`)
      .attach("file", VALID_PDF_BYTES, {
        filename: "non-member.pdf",
        contentType: "application/pdf",
      })
      .expect(403);
    expect(upload.body).toEqual({ error: "Forbidden" });
    expect(countDocuments(ctx.db)).toBe(before);
  });

  it("rejects a viewer upload before consuming an incomplete multipart body", async () => {
    const server = await listen(ctx.app);
    const before = countDocuments(ctx.db);
    const boundary = "----k3-authorization-boundary";
    const partialBody = Buffer.from(
      [
        `--${boundary}`,
        'Content-Disposition: form-data; name="file"; filename="huge.txt"',
        "Content-Type: text/plain",
        "",
        "partial bytes only",
      ].join("\r\n"),
      "utf8",
    );

    try {
      let clientRequest: http.ClientRequest | undefined;
      const outcome = await new Promise<{ status: number; body: string }>((resolve, reject) => {
        let settled = false;
        const timeout = setTimeout(() => {
          if (!settled) {
            settled = true;
            clientRequest?.destroy();
            reject(new Error("Expected a 403 response before the multipart body completed"));
          }
        }, 3000);

        clientRequest = http.request(
          {
            host: "127.0.0.1",
            port: server.port,
            path: `/api/orgs/${ORG_B_ID}/documents`,
            method: "POST",
            headers: {
              "Content-Type": `multipart/form-data; boundary=${boundary}`,
              "Content-Length": String(10 * 1024 * 1024),
            },
          },
          (response) => {
            let body = "";
            response.setEncoding("utf8");
            response.on("data", (chunk: string) => {
              body += chunk;
            });
            response.on("end", () => {
              if (!settled) {
                settled = true;
                clearTimeout(timeout);
                resolve({ status: response.statusCode ?? 0, body });
              }
            });
          },
        );
        clientRequest.on("error", () => {
          // Expected when the incomplete client request is torn down after the 403.
        });
        clientRequest.write(partialBody);
        // Intentionally never call end(): Multer would wait for the rest of the body.
      });

      expect(outcome.status).toBe(403);
      expect(JSON.parse(outcome.body)).toEqual({
        error: "Uploading requires the uploader role.",
      });
      clientRequest?.destroy();
      expect(countDocuments(ctx.db)).toBe(before);
    } finally {
      await server.close();
    }
  });
});
