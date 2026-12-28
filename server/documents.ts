import { randomUUID } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import { getOrgAuth, requireOrgMembership, requireUploader } from "./auth.js";
import type { SqliteDatabase } from "./db.js";
import { buildContentDisposition, uploadSingleDocument, validateUploadFile } from "./uploads.js";

export interface DocumentMetadata {
  id: string;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  uploadedBy: string;
  createdAt: string;
}

interface DocumentMetadataRow {
  id: string;
  original_name: string;
  mime_type: string;
  size_bytes: number;
  uploaded_by: string;
  created_at: string;
}

interface DocumentContentRow extends DocumentMetadataRow {
  content: Buffer;
}

const documentParamsSchema = z.object({
  documentId: z.string().min(1).max(128),
});

function toDocumentMetadata(row: DocumentMetadataRow): DocumentMetadata {
  return {
    id: row.id,
    originalName: row.original_name,
    mimeType: row.mime_type,
    sizeBytes: row.size_bytes,
    uploadedBy: row.uploaded_by,
    createdAt: row.created_at,
  };
}

export function createOrgRouter(db: SqliteDatabase): Router {
  const router = Router({ mergeParams: true });

  const listDocuments = db.prepare(
    `SELECT id, original_name, mime_type, size_bytes, uploaded_by, created_at
     FROM documents
     WHERE organisation_id = ?
     ORDER BY created_at DESC, id ASC`,
  );
  const findDocument = db.prepare(
    `SELECT id, original_name, mime_type, size_bytes, content, uploaded_by, created_at
     FROM documents
     WHERE id = ? AND organisation_id = ?`,
  );
  const insertDocument = db.prepare(
    `INSERT INTO documents
      (id, organisation_id, original_name, mime_type, size_bytes, content, uploaded_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );

  // Shared authorisation guard for every /api/orgs/:orgId/* route. This runs
  // before route handlers and before Multer parses any multipart bytes.
  router.use(requireOrgMembership(db));

  router.get("/documents", (_req, res) => {
    const auth = getOrgAuth(res);
    const rows = listDocuments.all(auth.orgId) as DocumentMetadataRow[];
    res.json({ documents: rows.map(toDocumentMetadata) });
  });

  router.post("/documents", requireUploader, uploadSingleDocument, (req, res) => {
    const auth = getOrgAuth(res);
    const file = req.file;
    if (!file) {
      res.status(400).json({ error: "A file upload is required in the 'file' field." });
      return;
    }

    const upload = validateUploadFile(file);
    const document: DocumentMetadata = {
      id: randomUUID(),
      originalName: upload.originalName,
      mimeType: upload.mimeType,
      sizeBytes: upload.sizeBytes,
      uploadedBy: auth.userId,
      createdAt: new Date().toISOString(),
    };

    insertDocument.run(
      document.id,
      auth.orgId,
      document.originalName,
      document.mimeType,
      document.sizeBytes,
      upload.bytes,
      document.uploadedBy,
      document.createdAt,
    );

    res.status(201).json({ document });
  });

  router.get("/documents/:documentId", (req, res) => {
    const auth = getOrgAuth(res);
    const parsedParams = documentParamsSchema.safeParse(req.params);
    if (!parsedParams.success) {
      res.status(400).json({ error: "Invalid document identifier." });
      return;
    }

    const row = findDocument.get(parsedParams.data.documentId, auth.orgId) as
      | DocumentContentRow
      | undefined;
    if (!row) {
      res.status(404).json({ error: "Document not found." });
      return;
    }

    res.setHeader("Content-Type", row.mime_type);
    res.setHeader("Content-Length", String(row.content.length));
    res.setHeader("Content-Disposition", buildContentDisposition(row.original_name));
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "no-store");
    res.status(200).send(row.content);
  });

  return router;
}
