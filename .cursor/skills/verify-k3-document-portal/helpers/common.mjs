import { execFileSync, spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";

const HELPERS_DIR = path.dirname(fileURLToPath(import.meta.url));

export const PROJECT_ROOT = path.resolve(HELPERS_DIR, "../../../..");
export const EVIDENCE_ROOT = path.join(PROJECT_ROOT, "test-results", "pstack-verification");
export const VERIFY_ARG_PREFIX = "--k3-verify-run=";

export const SEEDED = {
  userId: "user-1",
  userName: "Alex Morgan",
  orgA: { id: "org-a", name: "Organisation A", role: "uploader", label: "Uploader" },
  orgB: { id: "org-b", name: "Organisation B", role: "viewer", label: "Viewer" },
  sampleDocument: {
    id: "doc-sample-org-b",
    originalName: "sample-welcome.txt",
    mimeType: "text/plain",
    content: "Welcome to Organisation B. This is a synthetic sample document.\n",
  },
};

export const EXPECTED_SEED_COUNTS = {
  users: 1,
  organisations: 2,
  memberships: 2,
  sampleDocuments: 1,
};

export function validateRunId(runId) {
  if (typeof runId !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(runId)) {
    throw new Error(
      "A valid --run-id is required (letters, numbers, dot, underscore, hyphen; max 80 chars).",
    );
  }
  if (runId.includes("..")) {
    throw new Error("--run-id must not contain '..'.");
  }
  return runId;
}

export function runPaths(runId) {
  validateRunId(runId);
  const evidenceDir = path.join(EVIDENCE_ROOT, "evidence", runId);
  const scratchDir = path.join(EVIDENCE_ROOT, "scratch", runId);
  const stateDir = path.join(EVIDENCE_ROOT, "state");
  const stateFile = path.join(stateDir, `${runId}.json`);
  return {
    evidenceDir,
    scratchDir,
    stateDir,
    stateFile,
    dbPath: path.join(scratchDir, "app.db"),
    relative: {
      evidenceDir: toProjectRelative(evidenceDir),
      scratchDir: toProjectRelative(scratchDir),
      stateFile: toProjectRelative(stateFile),
      dbPath: toProjectRelative(path.join(scratchDir, "app.db")),
    },
  };
}

export function toProjectRelative(targetPath) {
  return path.relative(PROJECT_ROOT, targetPath).replaceAll("\\", "/");
}

export function sha256(buffer) {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

export function sleep(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export function ensureDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
}

export function writeJsonFile(filePath, value) {
  ensureDir(path.dirname(filePath));
  fs.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

export function readJsonFile(filePath) {
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

export function listFilesRecursive(dirPath) {
  if (!fs.existsSync(dirPath)) {
    return [];
  }
  const files = [];
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const entryPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      files.push(...listFilesRecursive(entryPath));
    } else if (entry.isFile()) {
      files.push(entryPath);
    }
  }
  return files.sort();
}

export function currentGitHead() {
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: PROJECT_ROOT,
      encoding: "utf8",
    }).trim();
  } catch {
    return "unknown";
  }
}

export function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === "EPERM";
  }
}

export async function waitForPidExit(pid, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isPidAlive(pid)) {
      return true;
    }
    await sleep(100);
  }
  return !isPidAlive(pid);
}

export async function stopOwnedPid(pid) {
  if (!isPidAlive(pid)) {
    return { pid, alreadyStopped: true, forceKilled: false };
  }
  try {
    process.kill(pid, "SIGTERM");
  } catch (error) {
    if (error?.code === "ESRCH") {
      return { pid, alreadyStopped: true, forceKilled: false };
    }
    throw error;
  }
  let exited = await waitForPidExit(pid, 5000);
  let forceKilled = false;
  if (!exited) {
    try {
      process.kill(pid, "SIGKILL");
    } catch (error) {
      if (error?.code !== "ESRCH") {
        throw error;
      }
    }
    forceKilled = true;
    exited = await waitForPidExit(pid, 3000);
  }
  return { pid, alreadyStopped: false, forceKilled, exited };
}

export function getListeningPids(port) {
  if (process.platform === "win32") {
    let output;
    try {
      output = execFileSync("netstat", ["-ano", "-p", "tcp"], {
        encoding: "utf8",
        windowsHide: true,
      });
    } catch {
      return [];
    }
    const pids = new Set();
    for (const line of output.split(/\r?\n/)) {
      const tokens = line.trim().split(/\s+/);
      if (tokens.length < 5 || tokens[0] !== "TCP") {
        continue;
      }
      const local = tokens[1] ?? "";
      const foreign = tokens[2] ?? "";
      const pidToken = tokens[tokens.length - 1] ?? "";
      if (
        local.endsWith(`:${port}`) &&
        foreign.endsWith(":0") &&
        /^\d+$/.test(pidToken) &&
        Number(pidToken) > 0
      ) {
        pids.add(Number(pidToken));
      }
    }
    return [...pids];
  }

  try {
    const output = execFileSync("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"], {
      encoding: "utf8",
    });
    return output
      .split(/\s+/)
      .filter(Boolean)
      .map((value) => Number(value));
  } catch (error) {
    if (error?.status === 1) {
      return [];
    }
  }

  try {
    const output = execFileSync("ss", ["-ltnp"], { encoding: "utf8" });
    const pids = new Set();
    for (const line of output.split(/\r?\n/)) {
      if (!line.includes(`:${port}`)) {
        continue;
      }
      for (const match of line.matchAll(/pid=(\d+)/g)) {
        pids.add(Number(match[1]));
      }
    }
    return [...pids];
  } catch {
    return [];
  }
}

export function getProcessCommandLine(pid) {
  if (!isPidAlive(pid)) {
    return null;
  }
  try {
    if (process.platform === "win32") {
      const script = `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CommandLine`;
      const output = execFileSync(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-Command", script],
        {
          encoding: "utf8",
          windowsHide: true,
          timeout: 15000,
        },
      ).trim();
      return output.length > 0 ? output : null;
    }
    if (process.platform === "linux" && fs.existsSync(`/proc/${pid}/cmdline`)) {
      const raw = fs.readFileSync(`/proc/${pid}/cmdline`, "utf8");
      return raw.replaceAll("\0", " ").trim() || null;
    }
    const output = execFileSync("ps", ["-p", String(pid), "-o", "command="], {
      encoding: "utf8",
    }).trim();
    return output.length > 0 ? output : null;
  } catch {
    return null;
  }
}

export function inspectProcessOwnership(state) {
  const alive = isPidAlive(state.pid);
  if (!alive) {
    return {
      alive: false,
      ownsPort: false,
      commandMatches: false,
      owned: false,
      commandLine: null,
      listeningPids: [],
    };
  }
  const commandLine = getProcessCommandLine(state.pid);
  const token = `${VERIFY_ARG_PREFIX}${state.runId}`;
  const commandMatches = commandLine?.includes(token) ?? false;
  let listeningPids = [];
  try {
    listeningPids = getListeningPids(state.port);
  } catch {
    listeningPids = [];
  }
  const ownsPort = listeningPids.includes(state.pid);
  return {
    alive: true,
    ownsPort,
    commandMatches,
    owned: commandMatches || ownsPort,
    commandLine,
    listeningPids,
  };
}

export async function getFreePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      if (!address || typeof address === "string") {
        probe.close();
        reject(new Error("Could not allocate a free TCP port."));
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

function buildProductionApp(logPath) {
  const env = { ...process.env, NO_COLOR: "1" };
  const result =
    process.platform === "win32"
      ? spawnSync(process.env.ComSpec ?? "cmd.exe", ["/d", "/s", "/c", "pnpm build"], {
          cwd: PROJECT_ROOT,
          env,
          encoding: "utf8",
          windowsHide: true,
        })
      : spawnSync("pnpm", ["build"], {
          cwd: PROJECT_ROOT,
          env,
          encoding: "utf8",
        });
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
  ensureDir(path.dirname(logPath));
  fs.writeFileSync(logPath, output, "utf8");
  return {
    status: result.status,
    error: result.error ? String(result.error.message ?? result.error) : null,
    logPath,
    output,
  };
}

function spawnProductionServer(state) {
  const sequence = state.logs.length + 1;
  const logName = `server-start-${sequence}.log`;
  const logPath = path.join(state.scratchDir, logName);
  ensureDir(state.scratchDir);
  const logFd = fs.openSync(logPath, "a");
  let child;
  try {
    child = spawn(
      process.execPath,
      [path.join("dist-server", "index.js"), `${VERIFY_ARG_PREFIX}${state.runId}`],
      {
        cwd: PROJECT_ROOT,
        env: {
          ...process.env,
          PORT: String(state.port),
          DATABASE_PATH: state.dbPath,
        },
        detached: true,
        stdio: ["ignore", logFd, logFd],
        windowsHide: true,
      },
    );
  } finally {
    fs.closeSync(logFd);
  }
  if (!child.pid) {
    throw new Error("Failed to spawn the production server process.");
  }
  child.unref();
  return { pid: child.pid, logName, logPath };
}

function readServerLogTail(logPath, maxLines = 60) {
  try {
    const lines = fs.readFileSync(logPath, "utf8").split(/\r?\n/);
    return lines.slice(-maxLines).join("\n").trim();
  } catch {
    return "";
  }
}

async function fetchJsonWithTimeout(url, timeoutMs = 4000) {
  const response = await fetch(url, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await response.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    body = undefined;
  }
  return {
    status: response.status,
    ok: response.ok,
    headers: Object.fromEntries(response.headers.entries()),
    body,
    text,
  };
}

async function fetchBytesWithTimeout(url, timeoutMs = 4000) {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(timeoutMs),
  });
  const bytes = Buffer.from(await response.arrayBuffer());
  return {
    status: response.status,
    ok: response.ok,
    headers: Object.fromEntries(response.headers.entries()),
    bytes,
  };
}

function makeCheck(id, ok, detail) {
  return { id, ok: Boolean(ok), detail };
}

export async function checkUsableInstance(baseUrl, { expectEmptyOrgA = false } = {}) {
  const checks = [];
  let me;
  let orgADocs;
  let orgBDocs;

  try {
    const health = await fetchJsonWithTimeout(`${baseUrl}/api/health`);
    checks.push(
      makeCheck("health", health.status === 200 && health.body?.status === "ok", {
        status: health.status,
        body: health.body,
      }),
    );
  } catch (error) {
    checks.push(makeCheck("health", false, { error: String(error?.message ?? error) }));
  }

  try {
    me = await fetchJsonWithTimeout(`${baseUrl}/api/me`);
    const organisations = Array.isArray(me.body?.organisations) ? me.body.organisations : [];
    const byId = new Map(organisations.map((org) => [org.id, org]));
    const orgA = byId.get(SEEDED.orgA.id);
    const orgB = byId.get(SEEDED.orgB.id);
    const ok =
      me.status === 200 &&
      me.body?.id === SEEDED.userId &&
      me.body?.name === SEEDED.userName &&
      organisations.length === 2 &&
      orgA?.name === SEEDED.orgA.name &&
      orgA?.role === SEEDED.orgA.role &&
      orgB?.name === SEEDED.orgB.name &&
      orgB?.role === SEEDED.orgB.role;
    checks.push(makeCheck("seeded-user-and-roles", ok, { status: me.status, body: me.body }));
  } catch (error) {
    checks.push(
      makeCheck("seeded-user-and-roles", false, { error: String(error?.message ?? error) }),
    );
  }

  try {
    orgADocs = await fetchJsonWithTimeout(`${baseUrl}/api/orgs/${SEEDED.orgA.id}/documents`);
    const docs = Array.isArray(orgADocs.body?.documents) ? orgADocs.body.documents : null;
    const ok =
      orgADocs.status === 200 &&
      docs !== null &&
      docs.every((doc) => !Object.hasOwn(doc, "content")) &&
      (!expectEmptyOrgA || docs.length === 0);
    checks.push(
      makeCheck("org-a-document-list", ok, {
        status: orgADocs.status,
        count: docs?.length ?? null,
        expectEmpty: expectEmptyOrgA,
      }),
    );
  } catch (error) {
    checks.push(
      makeCheck("org-a-document-list", false, { error: String(error?.message ?? error) }),
    );
  }

  try {
    orgBDocs = await fetchJsonWithTimeout(`${baseUrl}/api/orgs/${SEEDED.orgB.id}/documents`);
    const docs = Array.isArray(orgBDocs.body?.documents) ? orgBDocs.body.documents : [];
    const sampleMatches = docs.filter(
      (doc) =>
        doc.id === SEEDED.sampleDocument.id &&
        doc.originalName === SEEDED.sampleDocument.originalName &&
        doc.mimeType === SEEDED.sampleDocument.mimeType &&
        doc.sizeBytes === Buffer.byteLength(SEEDED.sampleDocument.content),
    );
    const ok = orgBDocs.status === 200 && docs.length === 1 && sampleMatches.length === 1;
    checks.push(
      makeCheck("org-b-seeded-sample-list", ok, {
        status: orgBDocs.status,
        documents: docs.map((doc) => ({
          id: doc.id,
          originalName: doc.originalName,
          mimeType: doc.mimeType,
          sizeBytes: doc.sizeBytes,
        })),
      }),
    );
  } catch (error) {
    checks.push(
      makeCheck("org-b-seeded-sample-list", false, { error: String(error?.message ?? error) }),
    );
  }

  try {
    const download = await fetchBytesWithTimeout(
      `${baseUrl}/api/orgs/${SEEDED.orgB.id}/documents/${SEEDED.sampleDocument.id}`,
    );
    const expected = Buffer.from(SEEDED.sampleDocument.content, "utf8");
    const ok =
      download.status === 200 &&
      download.bytes.equals(expected) &&
      download.headers["content-type"] === "text/plain" &&
      (download.headers["content-disposition"] ?? "").startsWith(
        `attachment; filename="${SEEDED.sampleDocument.originalName}"`,
      ) &&
      download.headers["x-content-type-options"] === "nosniff";
    checks.push(
      makeCheck("org-b-sample-download", ok, {
        status: download.status,
        contentType: download.headers["content-type"],
        contentDisposition: download.headers["content-disposition"],
        xContentTypeOptions: download.headers["x-content-type-options"],
        bytes: download.bytes.length,
        sha256: sha256(download.bytes),
      }),
    );
  } catch (error) {
    checks.push(
      makeCheck("org-b-sample-download", false, { error: String(error?.message ?? error) }),
    );
  }

  return {
    ok: checks.length > 0 && checks.every((check) => check.ok),
    checks,
  };
}

export function dbSnapshot(dbPath) {
  const db = new Database(dbPath, { readonly: true, fileMustExist: true, timeout: 3000 });
  try {
    const count = (table) => db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get().count;
    const memberships = db
      .prepare(
        "SELECT user_id, organisation_id, role FROM memberships ORDER BY user_id, organisation_id",
      )
      .all();
    const rows = db
      .prepare(
        `SELECT id, organisation_id, original_name, mime_type, size_bytes, uploaded_by,
                created_at, content
         FROM documents
         ORDER BY organisation_id, created_at, id`,
      )
      .all();
    const documents = rows.map((row) => {
      const content = Buffer.isBuffer(row.content) ? row.content : Buffer.from(row.content);
      return {
        id: row.id,
        organisationId: row.organisation_id,
        originalName: row.original_name,
        mimeType: row.mime_type,
        sizeBytes: row.size_bytes,
        uploadedBy: row.uploaded_by,
        createdAt: row.created_at,
        contentLength: content.length,
        contentSha256: sha256(content),
      };
    });
    return {
      counts: {
        users: count("users"),
        organisations: count("organisations"),
        memberships: count("memberships"),
        documents: count("documents"),
        sampleDocuments: documents.filter((doc) => doc.id === SEEDED.sampleDocument.id).length,
      },
      memberships: memberships.map((row) => ({
        userId: row.user_id,
        organisationId: row.organisation_id,
        role: row.role,
      })),
      documents,
    };
  } finally {
    db.close();
  }
}

export function checkSeededDatabase(snapshot) {
  const checks = [];
  for (const [key, expected] of Object.entries(EXPECTED_SEED_COUNTS)) {
    checks.push(
      makeCheck(`db-${key}`, snapshot.counts[key] === expected, {
        expected,
        actual: snapshot.counts[key],
      }),
    );
  }
  const membershipKey = (item) => `${item.userId}:${item.organisationId}:${item.role}`;
  const memberships = new Set(snapshot.memberships.map(membershipKey));
  const membershipsOk =
    snapshot.memberships.length === 2 &&
    memberships.has(`${SEEDED.userId}:${SEEDED.orgA.id}:uploader`) &&
    memberships.has(`${SEEDED.userId}:${SEEDED.orgB.id}:viewer`);
  checks.push(makeCheck("db-seeded-memberships", membershipsOk, snapshot.memberships));
  return {
    ok: checks.every((check) => check.ok),
    checks,
  };
}

export function loadState(runId) {
  const paths = runPaths(runId);
  if (!fs.existsSync(paths.stateFile)) {
    throw new Error(
      `No launch state found for run '${runId}' at ${paths.relative.stateFile}. Launch it first with: verify-k3.mjs launch --run-id ${runId}`,
    );
  }
  const state = readJsonFile(paths.stateFile);
  if (state.runId !== runId) {
    throw new Error(`State file run id '${state.runId}' does not match '${runId}'.`);
  }
  return state;
}

export function saveState(state) {
  const paths = runPaths(state.runId);
  writeJsonFile(paths.stateFile, state);
}

async function waitForReady({ state, expectEmptyOrgA, timeoutMs = 30000 }) {
  const deadline = Date.now() + timeoutMs;
  let lastProbe = null;
  while (Date.now() < deadline) {
    if (!isPidAlive(state.pid)) {
      return {
        ok: false,
        checks: lastProbe?.checks ?? [],
        error: `Server process ${state.pid} exited before the app became usable.`,
      };
    }
    lastProbe = await checkUsableInstance(state.baseUrl, { expectEmptyOrgA });
    if (lastProbe.ok) {
      return lastProbe;
    }
    await sleep(150);
  }
  return {
    ok: false,
    checks: lastProbe?.checks ?? [],
    error: `Timed out after ${timeoutMs}ms waiting for seeded user, organisations and sample document to be usable.`,
  };
}

export async function launchRun({ runId, port: portOverride, skipBuild = false }) {
  const paths = runPaths(runId);
  ensureDir(paths.evidenceDir);
  ensureDir(paths.scratchDir);

  const launchRecord = {
    runId,
    status: "launching",
    startedAt: new Date().toISOString(),
    commit: currentGitHead(),
    nodeVersion: process.version,
    projectRoot: PROJECT_ROOT,
    evidenceDir: paths.relative.evidenceDir,
    scratchDir: paths.relative.scratchDir,
  };

  if (fs.existsSync(paths.stateFile)) {
    throw new Error(
      `Run '${runId}' already has launch state at ${paths.relative.stateFile}. Run cleanup or choose a new run id.`,
    );
  }
  if (fs.existsSync(paths.dbPath)) {
    throw new Error(
      `Scratch database already exists at ${paths.relative.dbPath}. Run cleanup --run-id ${runId} or choose a new run id.`,
    );
  }

  const buildLogPath = path.join(paths.evidenceDir, "launch-build.log");
  if (!skipBuild) {
    const build = buildProductionApp(buildLogPath);
    launchRecord.build = {
      skipped: false,
      command: "pnpm build",
      status: build.status,
      error: build.error,
      log: "launch-build.log",
    };
    if (build.status !== 0) {
      launchRecord.status = "failed";
      launchRecord.error = `pnpm build failed with status ${String(build.status)}.`;
      launchRecord.finishedAt = new Date().toISOString();
      writeJsonFile(path.join(paths.evidenceDir, "launch.json"), launchRecord);
      fs.rmSync(paths.scratchDir, { recursive: true, force: true });
      throw new Error(`${launchRecord.error} See ${paths.relative.evidenceDir}/launch-build.log.`);
    }
  } else {
    launchRecord.build = { skipped: true, command: "pnpm build" };
  }

  let port;
  if (portOverride !== undefined) {
    const parsed = Number.parseInt(String(portOverride), 10);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
      throw new Error("--port must be an integer between 1 and 65535.");
    }
    if (getListeningPids(parsed).length > 0) {
      throw new Error(`Port ${parsed} is already in use. Choose another port or omit --port.`);
    }
    port = parsed;
  } else {
    port = await getFreePort();
  }

  const serverLogPath = path.join(paths.scratchDir, "server-start-1.log");
  const state = {
    runId,
    pid: 0,
    port,
    baseUrl: `http://127.0.0.1:${port}`,
    commit: launchRecord.commit,
    dbPath: paths.dbPath,
    scratchDir: paths.scratchDir,
    evidenceDir: paths.evidenceDir,
    launchedAt: new Date().toISOString(),
    ready: false,
    restarts: [],
    logs: [],
  };

  let spawned;
  try {
    spawned = spawnProductionServer(state);
  } catch (error) {
    launchRecord.status = "failed";
    launchRecord.error = String(error?.message ?? error);
    launchRecord.finishedAt = new Date().toISOString();
    writeJsonFile(path.join(paths.evidenceDir, "launch.json"), launchRecord);
    fs.rmSync(paths.scratchDir, { recursive: true, force: true });
    throw error;
  }
  state.pid = spawned.pid;
  state.logs.push({ pid: spawned.pid, port, log: spawned.logName });
  saveState(state);
  launchRecord.pid = spawned.pid;
  launchRecord.port = port;
  launchRecord.baseUrl = state.baseUrl;
  launchRecord.dbPath = paths.relative.dbPath;

  const readiness = await waitForReady({ state, expectEmptyOrgA: true });

  if (!readiness.ok) {
    const logTail = readServerLogTail(serverLogPath);
    const wasAlive = isPidAlive(spawned.pid);
    const stopResult = await stopOwnedPid(spawned.pid);
    const retainedLog = path.join(paths.evidenceDir, "server-logs", spawned.logName);
    ensureDir(path.dirname(retainedLog));
    if (fs.existsSync(serverLogPath)) {
      fs.copyFileSync(serverLogPath, retainedLog);
    }
    launchRecord.status = "failed";
    launchRecord.error = readiness.error ?? "Readiness checks failed.";
    launchRecord.readiness = readiness;
    launchRecord.serverLogTail = logTail;
    launchRecord.stopResult = { wasAlive, ...stopResult };
    launchRecord.finishedAt = new Date().toISOString();
    writeJsonFile(path.join(paths.evidenceDir, "launch.json"), launchRecord);
    fs.rmSync(paths.scratchDir, { recursive: true, force: true });
    try {
      fs.rmSync(paths.stateFile, { force: true });
    } catch {
      // Best-effort stale state cleanup after a failed launch.
    }
    throw new Error(
      `${launchRecord.error} See ${paths.relative.evidenceDir}/launch.json and server log.`,
    );
  }

  const dbExists = fs.existsSync(paths.dbPath);
  const launchDbCheck = dbExists
    ? checkSeededDatabase(dbSnapshot(paths.dbPath))
    : { ok: false, checks: [makeCheck("db-file", false, { path: paths.relative.dbPath })] };
  if (!launchDbCheck.ok) {
    await stopOwnedPid(spawned.pid);
    launchRecord.status = "failed";
    launchRecord.error = "Scratch database does not contain the expected idempotent seed.";
    launchRecord.readiness = readiness;
    launchRecord.dbCheck = launchDbCheck;
    launchRecord.finishedAt = new Date().toISOString();
    writeJsonFile(path.join(paths.evidenceDir, "launch.json"), launchRecord);
    fs.rmSync(paths.scratchDir, { recursive: true, force: true });
    try {
      fs.rmSync(paths.stateFile, { force: true });
    } catch {
      // Best-effort stale state cleanup after a failed launch.
    }
    throw new Error(launchRecord.error);
  }

  state.ready = true;
  state.readyAt = new Date().toISOString();
  state.readiness = readiness;
  state.dbCheck = launchDbCheck;
  saveState(state);

  launchRecord.status = "ready";
  launchRecord.readyAt = state.readyAt;
  launchRecord.readiness = readiness;
  launchRecord.dbCheck = launchDbCheck;
  launchRecord.finishedAt = new Date().toISOString();
  writeJsonFile(path.join(paths.evidenceDir, "launch.json"), launchRecord);

  return {
    ok: true,
    runId,
    status: "ready",
    pid: state.pid,
    port: state.port,
    baseUrl: state.baseUrl,
    commit: state.commit,
    dbPath: paths.relative.dbPath,
    evidenceDir: paths.relative.evidenceDir,
    stateFile: paths.relative.stateFile,
    readiness,
    dbCheck: launchDbCheck,
  };
}

export async function doctorRun(runId) {
  const paths = runPaths(runId);
  const checks = [];
  let state;
  try {
    state = loadState(runId);
    checks.push(
      makeCheck("state", true, {
        stateFile: paths.relative.stateFile,
        runId: state.runId,
        launchedAt: state.launchedAt,
        ready: state.ready,
      }),
    );
  } catch (error) {
    checks.push(makeCheck("state", false, { error: String(error?.message ?? error) }));
    return {
      ok: false,
      runId,
      checkedAt: new Date().toISOString(),
      checks,
    };
  }

  checks.push(makeCheck("launch-ready", state.ready === true, { ready: state.ready }));
  const ownership = inspectProcessOwnership(state);
  checks.push(
    makeCheck("process-alive", ownership.alive, {
      pid: state.pid,
      alive: ownership.alive,
    }),
  );
  checks.push(
    makeCheck("process-identity", ownership.commandMatches, {
      pid: state.pid,
      expectedToken: `${VERIFY_ARG_PREFIX}${state.runId}`,
      commandLine: ownership.commandLine,
    }),
  );
  checks.push(
    makeCheck("port-owned-by-process", ownership.ownsPort, {
      port: state.port,
      pid: state.pid,
      listeningPids: ownership.listeningPids,
    }),
  );

  const distIndex = path.join(PROJECT_ROOT, "dist", "index.html");
  const distServer = path.join(PROJECT_ROOT, "dist-server", "index.js");
  checks.push(
    makeCheck("build-artifacts", fs.existsSync(distIndex) && fs.existsSync(distServer), {
      distIndex: toProjectRelative(distIndex),
      distIndexExists: fs.existsSync(distIndex),
      distServer: toProjectRelative(distServer),
      distServerExists: fs.existsSync(distServer),
    }),
  );

  const head = currentGitHead();
  checks.push(
    makeCheck("revision-matches-launch", head === state.commit, {
      launchedCommit: state.commit,
      currentHead: head,
    }),
  );

  try {
    const indexResponse = await fetch(`${state.baseUrl}/`, {
      signal: AbortSignal.timeout(4000),
    });
    const html = await indexResponse.text();
    const assetMatch = html.match(/\/assets\/index-[^"']+\.js/);
    const assetPath = assetMatch?.[0] ?? null;
    let assetStatus = null;
    let assetType = null;
    if (assetPath) {
      const assetResponse = await fetch(`${state.baseUrl}${assetPath}`, {
        signal: AbortSignal.timeout(4000),
      });
      assetStatus = assetResponse.status;
      assetType = assetResponse.headers.get("content-type");
    }
    const ok =
      indexResponse.status === 200 &&
      html.includes('<div id="root">') &&
      html.includes("K3 Client Portal") &&
      assetPath !== null &&
      assetStatus === 200 &&
      (assetType ?? "").includes("javascript");
    checks.push(
      makeCheck("production-ui-served", ok, {
        indexStatus: indexResponse.status,
        assetPath,
        assetStatus,
        assetType,
      }),
    );
  } catch (error) {
    checks.push(
      makeCheck("production-ui-served", false, { error: String(error?.message ?? error) }),
    );
  }

  let snapshot = null;
  try {
    snapshot = dbSnapshot(state.dbPath);
    const dbSeedCheck = checkSeededDatabase(snapshot);
    checks.push(
      makeCheck("database-file-seeded", dbSeedCheck.ok, {
        dbPath: toProjectRelative(state.dbPath),
        counts: snapshot.counts,
        memberships: snapshot.memberships,
        failedChecks: dbSeedCheck.checks.filter((check) => !check.ok),
      }),
    );
  } catch (error) {
    checks.push(
      makeCheck("database-file-seeded", false, { error: String(error?.message ?? error) }),
    );
  }

  const usable = await checkUsableInstance(state.baseUrl, { expectEmptyOrgA: false });
  checks.push(...usable.checks.map((check) => ({ ...check, id: `usable:${check.id}` })));

  if (snapshot) {
    try {
      const [orgAResponse, orgBResponse] = await Promise.all([
        fetchJsonWithTimeout(`${state.baseUrl}/api/orgs/${SEEDED.orgA.id}/documents`),
        fetchJsonWithTimeout(`${state.baseUrl}/api/orgs/${SEEDED.orgB.id}/documents`),
      ]);
      const apiDocs = [
        ...(orgAResponse.body?.documents ?? []).map((doc) => ({
          id: doc.id,
          organisationId: SEEDED.orgA.id,
        })),
        ...(orgBResponse.body?.documents ?? []).map((doc) => ({
          id: doc.id,
          organisationId: SEEDED.orgB.id,
        })),
      ].sort((left, right) => left.id.localeCompare(right.id));
      const dbDocs = snapshot.documents
        .map((doc) => ({ id: doc.id, organisationId: doc.organisationId }))
        .sort((left, right) => left.id.localeCompare(right.id));
      checks.push(
        makeCheck("api-db-consistent", JSON.stringify(apiDocs) === JSON.stringify(dbDocs), {
          apiDocumentIds: apiDocs,
          dbDocumentIds: dbDocs,
        }),
      );
    } catch (error) {
      checks.push(
        makeCheck("api-db-consistent", false, { error: String(error?.message ?? error) }),
      );
    }
  }

  return {
    ok: checks.every((check) => check.ok),
    runId,
    checkedAt: new Date().toISOString(),
    baseUrl: state.baseUrl,
    port: state.port,
    pid: state.pid,
    commit: state.commit,
    checks,
  };
}

export async function restartRun(state, { evidenceLabel = "restart" } = {}) {
  const paths = runPaths(state.runId);
  ensureDir(paths.evidenceDir);
  const restartNumber = state.restarts.length + 1;
  const record = {
    runId: state.runId,
    restartNumber,
    evidenceLabel,
    startedAt: new Date().toISOString(),
    oldPid: state.pid,
    oldPort: state.port,
    oldBaseUrl: state.baseUrl,
    dbPath: toProjectRelative(state.dbPath),
    status: "stopping",
  };

  const ownership = inspectProcessOwnership(state);
  if (ownership.alive && ownership.owned) {
    record.stop = await stopOwnedPid(state.pid);
  } else if (ownership.alive) {
    throw new Error(
      `Refusing to restart: PID ${state.pid} is alive but could not be confirmed as this run's server.`,
    );
  } else {
    record.stop = { pid: state.pid, alreadyStopped: true, forceKilled: false };
  }

  if (!fs.existsSync(state.dbPath)) {
    record.status = "failed";
    record.error = `Scratch database is missing at ${toProjectRelative(state.dbPath)}.`;
    record.finishedAt = new Date().toISOString();
    writeJsonFile(path.join(paths.evidenceDir, `restart-${restartNumber}.json`), record);
    throw new Error(record.error);
  }

  const newPort = await getFreePort();
  state.port = newPort;
  state.baseUrl = `http://127.0.0.1:${newPort}`;
  state.ready = false;
  record.newPort = newPort;
  record.newBaseUrl = state.baseUrl;

  let spawned;
  try {
    spawned = spawnProductionServer(state);
  } catch (error) {
    record.status = "failed";
    record.error = String(error?.message ?? error);
    record.finishedAt = new Date().toISOString();
    writeJsonFile(path.join(paths.evidenceDir, `restart-${restartNumber}.json`), record);
    throw error;
  }

  state.pid = spawned.pid;
  state.logs.push({ pid: spawned.pid, port: newPort, log: spawned.logName });
  const historyEntry = {
    restartNumber,
    at: new Date().toISOString(),
    oldPid: record.oldPid,
    oldPort: record.oldPort,
    newPid: spawned.pid,
    newPort,
    newBaseUrl: state.baseUrl,
    log: spawned.logName,
  };
  state.restarts.push(historyEntry);
  saveState(state);
  record.newPid = spawned.pid;
  record.log = spawned.logName;
  record.status = "starting";

  const readiness = await waitForReady({ state, expectEmptyOrgA: false });
  record.readiness = readiness;

  let dbCheck = null;
  if (readiness.ok) {
    try {
      const snapshot = dbSnapshot(state.dbPath);
      dbCheck = checkSeededDatabase(snapshot);
      record.dbCounts = snapshot.counts;
    } catch (error) {
      dbCheck = {
        ok: false,
        checks: [makeCheck("db-readable", false, { error: String(error?.message ?? error) })],
      };
    }
    record.dbCheck = dbCheck;
  }

  if (!readiness.ok || !dbCheck?.ok) {
    const logPath = path.join(state.scratchDir, spawned.logName);
    record.status = "failed";
    record.error = readiness.ok
      ? "Seeded database counts were not idempotent after restart."
      : (readiness.error ?? "Restart readiness checks failed.");
    record.serverLogTail = readServerLogTail(logPath);
    record.finishedAt = new Date().toISOString();
    writeJsonFile(path.join(paths.evidenceDir, `restart-${restartNumber}.json`), record);
    writeJsonFile(path.join(paths.evidenceDir, "restart.json"), record);
    const retainedLog = path.join(paths.evidenceDir, "server-logs", spawned.logName);
    ensureDir(path.dirname(retainedLog));
    if (fs.existsSync(logPath)) {
      fs.copyFileSync(logPath, retainedLog);
    }
    throw new Error(record.error);
  }

  state.ready = true;
  state.readyAt = new Date().toISOString();
  state.readiness = readiness;
  state.dbCheck = dbCheck;
  Object.assign(historyEntry, { readyAt: state.readyAt });
  saveState(state);

  record.status = "ready";
  record.finishedAt = new Date().toISOString();
  writeJsonFile(path.join(paths.evidenceDir, `restart-${restartNumber}.json`), record);
  writeJsonFile(path.join(paths.evidenceDir, "restart.json"), record);
  return { state, record };
}

export async function cleanupRun(runId) {
  const paths = runPaths(runId);
  ensureDir(paths.evidenceDir);
  const receipt = {
    runId,
    cleanedAt: new Date().toISOString(),
    evidenceDir: paths.relative.evidenceDir,
    stateFile: paths.relative.stateFile,
    scratchDir: paths.relative.scratchDir,
    server: null,
    logsRetained: [],
    scratchRemoved: false,
    stateRemoved: false,
    warnings: [],
    evidenceRetained: false,
    proofArtifactsPreserved: false,
  };

  const hadState = fs.existsSync(paths.stateFile);
  if (hadState) {
    let state;
    try {
      state = readJsonFile(paths.stateFile);
    } catch (error) {
      receipt.warnings.push(`Could not parse state file: ${String(error?.message ?? error)}`);
      state = null;
    }
    if (state) {
      const ownership = inspectProcessOwnership(state);
      if (ownership.alive && ownership.owned) {
        receipt.server = await stopOwnedPid(state.pid);
      } else if (ownership.alive) {
        receipt.server = {
          pid: state.pid,
          stopped: false,
          reason:
            "PID is alive but is not confirmed as this run's server (command line token and port ownership did not match); refusing to kill it.",
        };
        receipt.warnings.push(receipt.server.reason);
      } else {
        receipt.server = { pid: state.pid, alreadyStopped: true, stopped: false };
      }
    }
  } else {
    receipt.warnings.push(
      "No state file was present; only scratch state for this run id is removed.",
    );
  }

  if (fs.existsSync(paths.scratchDir)) {
    const logsDir = path.join(paths.evidenceDir, "server-logs");
    for (const entry of fs.readdirSync(paths.scratchDir)) {
      if (!entry.endsWith(".log")) {
        continue;
      }
      const source = path.join(paths.scratchDir, entry);
      if (!fs.statSync(source).isFile()) {
        continue;
      }
      ensureDir(logsDir);
      const destination = path.join(logsDir, entry);
      fs.copyFileSync(source, destination);
      receipt.logsRetained.push(toProjectRelative(destination));
    }
    fs.rmSync(paths.scratchDir, { recursive: true, force: true });
    receipt.scratchRemoved = !fs.existsSync(paths.scratchDir);
  }

  if (fs.existsSync(paths.stateFile)) {
    fs.rmSync(paths.stateFile, { force: true });
    receipt.stateRemoved = !fs.existsSync(paths.stateFile);
    try {
      if (fs.existsSync(paths.stateDir) && fs.readdirSync(paths.stateDir).length === 0) {
        fs.rmdirSync(paths.stateDir);
      }
    } catch {
      // Best-effort removal of an empty state directory.
    }
  }

  const filesBeforeReceipt = listFilesRecursive(paths.evidenceDir);
  receipt.evidenceFilesBeforeReceipt = filesBeforeReceipt.map((file) => ({
    path: toProjectRelative(file),
    bytes: fs.statSync(file).size,
  }));
  const receiptPath = path.join(paths.evidenceDir, "cleanup-receipt.json");
  receipt.evidenceRetained = fs.existsSync(paths.evidenceDir);
  receipt.proofArtifactsPreserved =
    receipt.evidenceRetained && filesBeforeReceipt.every((file) => fs.existsSync(file));
  receipt.evidenceFiles = listFilesRecursive(paths.evidenceDir).map((file) => ({
    path: toProjectRelative(file),
    bytes: fs.statSync(file).size,
  }));
  receipt.totalEvidenceFiles = receipt.evidenceFiles.length;
  writeJsonFile(receiptPath, receipt);
  receipt.evidenceFiles.push({
    path: toProjectRelative(receiptPath),
    bytes: fs.statSync(receiptPath).size,
  });
  receipt.totalEvidenceFiles = receipt.evidenceFiles.length;
  return receipt;
}

export function printHelp() {
  const cli = "node .cursor/skills/verify-k3-document-portal/helpers/verify-k3.mjs";
  const help = `K3 document portal verification helper

Usage:
  ${cli} launch --run-id <id> [--port <port>]
  ${cli} doctor --run-id <id>
  ${cli} drive --run-id <id> --feature <${"org-switch"}|uploader-upload|viewer-readonly|safe-download|upload-failure|all>
  ${cli} restart --run-id <id>
  ${cli} cleanup --run-id <id>
  ${cli} help

Notes:
  - Run from the repository root. Dependencies and Chromium must be installed.
  - launch runs 'pnpm build', starts node dist-server/index.js on a free 127.0.0.1 port
    with an empty scratch DATABASE_PATH, and waits until the seeded user, organisation
    roles, lists, sample document and scratch DB are usable.
  - drive uses real Chromium interactions through @playwright/test and HTTP/DB checks.
    The uploader-upload flow performs a real server restart on the same scratch database.
  - cleanup stops only the recorded, owned PID, copies server logs to evidence, removes
    scratch state and state file, and keeps test-results/pstack-verification/evidence/<id>/.
  - Set K3_VERIFY_RUN_ID or pass --run-id. Generate one unique id per verification run.
`;
  return help;
}
