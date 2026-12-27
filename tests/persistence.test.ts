import { type ChildProcess, spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import request from "supertest";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../server/app.js";
import {
  ORG_A_ID,
  ORG_B_ID,
  SAMPLE_DOCUMENT_ID,
  type SqliteDatabase,
  openDatabase,
} from "../server/db.js";
import { VALID_PDF_BYTES, countDocuments, makeTempDir, removeTempDir } from "./helpers.js";

interface DocumentMetadata {
  id: string;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  uploadedBy: string;
  createdAt: string;
}

interface RunningProcessServer {
  baseUrl: string;
  stop: () => Promise<void>;
}

const PROJECT_ROOT = process.cwd();
const TSX_CLI = path.resolve(PROJECT_ROOT, "node_modules/tsx/dist/cli.mjs");
const SERVER_ENTRY = path.resolve(PROJECT_ROOT, "server/index.ts");
const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    removeTempDir(dir);
  }
});

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      if (!address || typeof address === "string") {
        probe.close();
        reject(new Error("Could not allocate a TCP port"));
        return;
      }
      const { port } = address;
      probe.close((error) => {
        if (error) {
          reject(error);
        } else {
          resolve(port);
        }
      });
    });
  });
}

async function stopProcess(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return;
  }
  await new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      if (child.exitCode === null) {
        child.kill("SIGKILL");
      }
    }, 5000);
    child.once("exit", finish);
    child.kill("SIGTERM");
  });
}

async function startFreshServer(databasePath: string): Promise<RunningProcessServer> {
  const port = await getFreePort();
  const child = spawn(process.execPath, [TSX_CLI, SERVER_ENTRY], {
    cwd: PROJECT_ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      DATABASE_PATH: databasePath,
      NODE_ENV: "test",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  let output = "";
  let exited = false;
  let exitDescription = "";
  child.stdout?.on("data", (chunk: Buffer) => {
    output += chunk.toString("utf8");
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    output += chunk.toString("utf8");
  });
  child.once("exit", (code, signal) => {
    exited = true;
    exitDescription = `code=${String(code)} signal=${String(signal)}`;
  });

  const baseUrl = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    if (exited) {
      throw new Error(`Fresh server exited before it was ready (${exitDescription}): ${output}`);
    }
    try {
      const response = await fetch(`${baseUrl}/api/health`);
      if (response.ok) {
        return {
          baseUrl,
          stop: async () => {
            await stopProcess(child);
          },
        };
      }
    } catch {
      // Not listening yet.
    }
    await wait(100);
  }

  await stopProcess(child);
  throw new Error(`Fresh server did not become ready in time: ${output}`);
}

describe("persistence and restart behaviour", () => {
  it("re-seeds idempotently without wiping uploaded documents", async () => {
    const tempDir = makeTempDir("k3-idempotent-seed-");
    tempDirs.push(tempDir);
    const databasePath = path.join(tempDir, "app.db");

    let firstDb: SqliteDatabase | undefined;
    let secondDb: SqliteDatabase | undefined;
    try {
      firstDb = openDatabase(databasePath);
      const firstApp = createApp({ db: firstDb });
      await request(firstApp)
        .post(`/api/orgs/${ORG_A_ID}/documents`)
        .attach("file", VALID_PDF_BYTES, {
          filename: "before-restart.pdf",
          contentType: "application/pdf",
        })
        .expect(201);
      firstDb.close();
      firstDb = undefined;

      secondDb = openDatabase(databasePath);
      const secondApp = createApp({ db: secondDb });

      const userCount = (
        secondDb.prepare("SELECT COUNT(*) AS count FROM users").get() as {
          count: number;
        }
      ).count;
      const organisationCount = (
        secondDb.prepare("SELECT COUNT(*) AS count FROM organisations").get() as {
          count: number;
        }
      ).count;
      const membershipCount = (
        secondDb.prepare("SELECT COUNT(*) AS count FROM memberships").get() as {
          count: number;
        }
      ).count;
      const sampleCount = (
        secondDb
          .prepare("SELECT COUNT(*) AS count FROM documents WHERE id = ?")
          .get(SAMPLE_DOCUMENT_ID) as { count: number }
      ).count;

      expect(userCount).toBe(1);
      expect(organisationCount).toBe(2);
      expect(membershipCount).toBe(2);
      expect(sampleCount).toBe(1);
      expect(countDocuments(secondDb)).toBe(2);

      const orgAList = await request(secondApp).get(`/api/orgs/${ORG_A_ID}/documents`).expect(200);
      expect(orgAList.body.documents).toHaveLength(1);
      expect(orgAList.body.documents[0].originalName).toBe("before-restart.pdf");

      const orgBList = await request(secondApp).get(`/api/orgs/${ORG_B_ID}/documents`).expect(200);
      expect(orgBList.body.documents).toHaveLength(1);
      expect(orgBList.body.documents[0].id).toBe(SAMPLE_DOCUMENT_ID);
    } finally {
      if (firstDb?.open) {
        firstDb.close();
      }
      if (secondDb?.open) {
        secondDb.close();
      }
    }
  });

  it("keeps uploaded metadata and bytes across a fresh server process restart", async () => {
    const tempDir = makeTempDir("k3-fresh-process-restart-");
    tempDirs.push(tempDir);
    const databasePath = path.join(tempDir, "app.db");
    const uploadedBytes = Buffer.from("%PDF-1.4\n% synthetic restart-persistence proof\n", "utf8");

    let firstServer: RunningProcessServer | undefined;
    let secondServer: RunningProcessServer | undefined;
    try {
      firstServer = await startFreshServer(databasePath);

      const form = new FormData();
      form.append(
        "file",
        new Blob([uploadedBytes], { type: "application/pdf" }),
        "restart-proof.pdf",
      );
      const uploadResponse = await fetch(`${firstServer.baseUrl}/api/orgs/${ORG_A_ID}/documents`, {
        method: "POST",
        body: form,
      });
      expect(uploadResponse.status).toBe(201);
      const uploadBody = (await uploadResponse.json()) as {
        document: DocumentMetadata;
      };
      expect(uploadBody.document).toMatchObject({
        originalName: "restart-proof.pdf",
        mimeType: "application/pdf",
        sizeBytes: uploadedBytes.length,
      });

      await firstServer.stop();
      firstServer = undefined;
      expect(fs.existsSync(databasePath)).toBe(true);

      secondServer = await startFreshServer(databasePath);

      const meResponse = await fetch(`${secondServer.baseUrl}/api/me`);
      expect(meResponse.status).toBe(200);

      const listResponse = await fetch(`${secondServer.baseUrl}/api/orgs/${ORG_A_ID}/documents`);
      expect(listResponse.status).toBe(200);
      const listBody = (await listResponse.json()) as {
        documents: DocumentMetadata[];
      };
      expect(listBody.documents).toEqual([uploadBody.document]);

      const downloadResponse = await fetch(
        `${secondServer.baseUrl}/api/orgs/${ORG_A_ID}/documents/${uploadBody.document.id}`,
      );
      expect(downloadResponse.status).toBe(200);
      expect(downloadResponse.headers.get("content-disposition")).toMatch(
        /^attachment; filename="restart-proof\.pdf"/,
      );
      expect(downloadResponse.headers.get("x-content-type-options")).toBe("nosniff");
      const downloadedBytes = Buffer.from(await downloadResponse.arrayBuffer());
      expect(downloadedBytes.equals(uploadedBytes)).toBe(true);

      const seededListResponse = await fetch(
        `${secondServer.baseUrl}/api/orgs/${ORG_B_ID}/documents`,
      );
      expect(seededListResponse.status).toBe(200);
      const seededListBody = (await seededListResponse.json()) as {
        documents: DocumentMetadata[];
      };
      expect(seededListBody.documents.filter((doc) => doc.id === SAMPLE_DOCUMENT_ID)).toHaveLength(
        1,
      );
      expect(seededListBody.documents).toHaveLength(1);
    } finally {
      if (firstServer) {
        await firstServer.stop();
      }
      if (secondServer) {
        await secondServer.stop();
      }
    }
  }, 30_000);
});
