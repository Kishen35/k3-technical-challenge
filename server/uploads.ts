import path from "node:path";
import type { NextFunction, Request, RequestHandler, Response } from "express";
import multer from "multer";

export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;

interface AllowedFileType {
  mimeType: string;
  extensions: readonly string[];
}

export const ALLOWED_FILE_TYPES: readonly AllowedFileType[] = [
  { mimeType: "application/pdf", extensions: [".pdf"] },
  { mimeType: "text/plain", extensions: [".txt"] },
  { mimeType: "image/png", extensions: [".png"] },
  { mimeType: "image/jpeg", extensions: [".jpg", ".jpeg"] },
];

export class UploadError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "UploadError";
    this.status = status;
  }
}

export interface ValidatedUpload {
  originalName: string;
  mimeType: string;
  bytes: Buffer;
  sizeBytes: number;
}

export function normalizeMimeType(value: string): string {
  return (value.split(";")[0] ?? "").trim().toLowerCase();
}

function stripControlCharacters(value: string): string {
  let result = "";
  for (const character of value) {
    const codePoint = character.codePointAt(0) ?? 0;
    if (codePoint >= 0x20 && codePoint !== 0x7f) {
      result += character;
    }
  }
  return result;
}

export function sanitizeOriginalName(rawName: string): string {
  // The name is display data only; strip any path components and control characters.
  const withoutPaths = rawName.replace(/\\/g, "/").split("/").pop() ?? "";
  const cleaned = stripControlCharacters(withoutPaths)
    .replace(/["<>|?*:]/g, "_")
    .trim();
  return cleaned.slice(0, 255);
}

function assertAllowedFileMetadata(mimeTypeHeader: string, originalName: string): string {
  const mimeType = normalizeMimeType(mimeTypeHeader);
  const allowedType = ALLOWED_FILE_TYPES.find((entry) => entry.mimeType === mimeType);
  if (!allowedType) {
    throw new UploadError(400, "Unsupported file type. Allowed types are PDF, TXT, PNG and JPEG.");
  }

  const extension = path.extname(sanitizeOriginalName(originalName)).toLowerCase();
  if (!extension || !allowedType.extensions.includes(extension)) {
    throw new UploadError(400, "File extension does not match the declared file type.");
  }

  return mimeType;
}

export function validateUploadFile(file: Express.Multer.File): ValidatedUpload {
  if (file.buffer.length > MAX_UPLOAD_BYTES) {
    throw new UploadError(413, "File exceeds the 5 MiB upload limit.");
  }

  const mimeType = assertAllowedFileMetadata(file.mimetype, file.originalname);
  const originalName = sanitizeOriginalName(file.originalname);
  if (!originalName) {
    throw new UploadError(400, "A valid file name is required.");
  }

  return {
    originalName,
    mimeType,
    bytes: file.buffer,
    sizeBytes: file.buffer.length,
  };
}

export function buildContentDisposition(originalName: string): string {
  const cleaned = sanitizeOriginalName(originalName) || "document";
  const asciiFallback = cleaned.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_") || "document";
  const encoded = encodeURIComponent(cleaned).replace(
    /['()*]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_UPLOAD_BYTES,
    files: 1,
    fields: 5,
    fieldSize: 8 * 1024,
    parts: 8,
  },
  fileFilter: (_req, file, callback) => {
    try {
      assertAllowedFileMetadata(file.mimetype, file.originalname);
      callback(null, true);
    } catch (error) {
      callback(error instanceof Error ? error : new UploadError(400, "Invalid upload."));
    }
  },
});

const singleFileParser = upload.single("file");

export const uploadSingleDocument: RequestHandler = (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  singleFileParser(req, res, (error: unknown) => {
    if (error && !(error instanceof multer.MulterError) && !(error instanceof UploadError)) {
      next(new UploadError(400, "Invalid multipart upload."));
      return;
    }
    next(error);
  });
};
