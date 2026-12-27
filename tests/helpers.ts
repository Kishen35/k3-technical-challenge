import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import type { Express } from "express";
import { createApp } from "../server/app.js";
import { type SqliteDatabase, openDatabase } from "../server/db.js";

export interface TestContext {
  app: Express;
  db: SqliteDatabase;
}

export const VALID_PDF_BYTES = Buffer.from("%PDF-1.4\n% synthetic test document\n", "utf8");

export function createTestContext(databasePath = ":memory:"): TestContext {
  const db = openDatabase(databasePath);
  const app = createApp({ db });
  return { app, db };
}

export function closeTestContext(ctx: TestContext): void {
  if (ctx.db.open) {
    ctx.db.close();
  }
}

export function countDocuments(db: SqliteDatabase): number {
  const row = db.prepare("SELECT COUNT(*) AS count FROM documents").get() as { count: number };
  return row.count;
}

export function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

export function removeTempDir(dir: string): void {
  fs.rmSync(dir, { recursive: true, force: true });
}

export interface RunningTestServer {
  server: http.Server;
  baseUrl: string;
  port: number;
  close: () => Promise<void>;
}

export async function listen(app: Express): Promise<RunningTestServer> {
  const server = http.createServer(app);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address() as AddressInfo;

  return {
    server,
    baseUrl: `http://127.0.0.1:${address.port}`,
    port: address.port,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) {
            reject(error);
          } else {
            resolve();
          }
        });
      });
    },
  };
}
