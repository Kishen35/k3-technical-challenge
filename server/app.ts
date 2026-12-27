import fs from "node:fs";
import path from "node:path";
import express, { type Express, type NextFunction, type Request, type Response } from "express";
import multer from "multer";
import { getCurrentUser } from "./auth.js";
import { type SqliteDatabase, openDatabase } from "./db.js";
import { createOrgRouter } from "./documents.js";
import { UploadError } from "./uploads.js";

export interface CreateAppOptions {
  databasePath?: string;
  db?: SqliteDatabase;
}

export function createApp(options: CreateAppOptions = {}): Express {
  const db = options.db ?? openDatabase(options.databasePath);
  const app = express();
  app.disable("x-powered-by");
  app.locals.db = db;

  app.get("/api/health", (_req, res) => {
    res.json({ status: "ok" });
  });

  app.get("/api/me", (_req, res) => {
    const user = getCurrentUser(db);
    if (!user) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    res.json(user);
  });

  app.use("/api/orgs/:orgId", createOrgRouter(db));

  app.use("/api", (_req, res) => {
    res.status(404).json({ error: "Not found." });
  });

  const staticDir = path.resolve(process.cwd(), "dist");
  if (fs.existsSync(staticDir)) {
    app.use(express.static(staticDir));
    app.get("/{*splat}", (req, res, next) => {
      if (req.path.startsWith("/api/")) {
        next();
        return;
      }
      res.sendFile(path.join(staticDir, "index.html"));
    });
  }

  app.use(errorHandler);

  return app;
}

function errorHandler(error: unknown, _req: Request, res: Response, next: NextFunction): void {
  if (res.headersSent) {
    next(error);
    return;
  }

  if (error instanceof UploadError) {
    res.status(error.status).json({ error: error.message });
    return;
  }

  if (error instanceof multer.MulterError) {
    if (error.code === "LIMIT_FILE_SIZE") {
      res.status(413).json({ error: "File exceeds the 5 MiB upload limit." });
      return;
    }
    if (error.code === "LIMIT_UNEXPECTED_FILE" || error.code === "LIMIT_FILE_COUNT") {
      res.status(400).json({ error: "Upload must contain a single file in the 'file' field." });
      return;
    }
    res.status(400).json({ error: "Invalid multipart upload." });
    return;
  }

  console.error("Unhandled request error", error);
  res.status(500).json({ error: "Internal server error." });
}
