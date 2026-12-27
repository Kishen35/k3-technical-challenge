import fs from "node:fs";
import path from "node:path";
import { chromium, expect } from "@playwright/test";
import {
  SEEDED,
  dbSnapshot,
  ensureDir,
  loadState,
  restartRun,
  runPaths,
  sha256,
  writeJsonFile,
} from "./common.mjs";

export const FEATURES = {
  "org-switch": {
    title: "Organisation and role switching with list isolation",
    file: "features/organisation-switching.md",
  },
  "uploader-upload": {
    title: "Uploader success, list refresh and restart persistence",
    file: "features/uploader-upload.md",
  },
  "viewer-readonly": {
    title: "Viewer read-only state and server-side upload rejection",
    file: "features/viewer-readonly.md",
  },
  "safe-download": {
    title: "Safe downloads and cross-organisation 404 isolation",
    file: "features/safe-download.md",
  },
  "upload-failure": {
    title: "Upload failure states without side effects",
    file: "features/upload-failure.md",
  },
};

export const FEATURE_ORDER = [
  "org-switch",
  "uploader-upload",
  "viewer-readonly",
  "safe-download",
  "upload-failure",
];

function normalizeText(value) {
  return (value ?? "").replace(/\s+/g, " ").trim();
}

function relativeToEvidence(rec, targetPath) {
  return path.relative(rec.evidenceDir, targetPath).replaceAll("\\", "/");
}

function createRecorder(state, feature) {
  return {
    runId: state.runId,
    feature,
    featureTitle: FEATURES[feature]?.title ?? feature,
    evidenceDir: state.evidenceDir,
    startedAt: new Date().toISOString(),
    baseUrlAtStart: state.baseUrl,
    commit: state.commit,
    steps: [],
    assertions: [],
    artifacts: [],
    network: [],
    data: {},
    activePage: null,
  };
}

function step(rec, action, detail) {
  rec.steps.push({
    at: new Date().toISOString(),
    action,
    detail: detail ?? null,
  });
}

function check(rec, name, condition, detail) {
  const ok = Boolean(condition);
  rec.assertions.push({ name, ok, detail: detail ?? null });
  if (!ok) {
    const suffix = detail === undefined ? "" : ` :: ${JSON.stringify(detail)}`;
    throw new Error(`Assertion failed: ${name}${suffix}`);
  }
}

function addArtifact(rec, kind, absolutePath) {
  if (!fs.existsSync(absolutePath)) {
    return;
  }
  rec.artifacts.push({
    kind,
    path: relativeToEvidence(rec, absolutePath),
    bytes: fs.statSync(absolutePath).size,
  });
}

function writeEvidenceJson(rec, relativePath, value) {
  const absolutePath = path.join(rec.evidenceDir, relativePath);
  writeJsonFile(absolutePath, value);
  addArtifact(rec, "json", absolutePath);
  return value;
}

function writeEvidenceBytes(rec, relativePath, bytes) {
  const absolutePath = path.join(rec.evidenceDir, relativePath);
  ensureDir(path.dirname(absolutePath));
  fs.writeFileSync(absolutePath, bytes);
  addArtifact(rec, "download", absolutePath);
  return absolutePath;
}

async function capture(page, rec, name) {
  const screenshotPath = path.join(rec.evidenceDir, "screenshots", `${name}.png`);
  const ariaPath = path.join(rec.evidenceDir, "aria", `${name}.yml`);
  const textPath = path.join(rec.evidenceDir, "text", `${name}.txt`);
  ensureDir(path.dirname(screenshotPath));
  ensureDir(path.dirname(ariaPath));
  ensureDir(path.dirname(textPath));
  await page.screenshot({ path: screenshotPath, fullPage: true });
  const aria = await page.locator("body").ariaSnapshot();
  fs.writeFileSync(ariaPath, aria, "utf8");
  const bodyText = await page.locator("body").innerText();
  fs.writeFileSync(textPath, bodyText, "utf8");
  addArtifact(rec, "screenshot", screenshotPath);
  addArtifact(rec, "aria-snapshot", ariaPath);
  addArtifact(rec, "text-snapshot", textPath);
  step(rec, `capture ${name}`, {
    screenshot: relativeToEvidence(rec, screenshotPath),
    aria: relativeToEvidence(rec, ariaPath),
    text: relativeToEvidence(rec, textPath),
  });
}

async function captureFailure(page, rec) {
  if (!page || page.isClosed()) {
    return;
  }
  try {
    const screenshotPath = path.join(rec.evidenceDir, "screenshots", `${rec.feature}-failure.png`);
    ensureDir(path.dirname(screenshotPath));
    await page.screenshot({ path: screenshotPath, fullPage: true, timeout: 5000 });
    addArtifact(rec, "failure-screenshot", screenshotPath);
    const textPath = path.join(rec.evidenceDir, "text", `${rec.feature}-failure.txt`);
    fs.writeFileSync(textPath, await page.locator("body").innerText({ timeout: 3000 }), "utf8");
    addArtifact(rec, "failure-text", textPath);
  } catch {
    // Best-effort failure capture; the original error is recorded by the caller.
  }
}

async function waitForDocumentsSettled(page) {
  await expect(
    page
      .getByTestId("document-list")
      .or(page.getByTestId("documents-empty"))
      .or(page.getByTestId("documents-error")),
  ).toBeVisible();
}

async function waitForInitialOrgA(page) {
  await expect(page.getByTestId("signed-in-user")).toHaveText(`Signed in as ${SEEDED.userName}`);
  await expect(page.getByTestId("current-organisation")).toHaveText(SEEDED.orgA.name);
  await expect(page.getByTestId("current-role")).toHaveText(`Role: ${SEEDED.orgA.label}`);
  await waitForDocumentsSettled(page);
}

async function openSession(state, rec) {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 1280, height: 1000 },
    acceptDownloads: true,
  });
  const page = await context.newPage();
  page.on("response", (response) => {
    try {
      const url = new URL(response.url());
      if (url.pathname.startsWith("/api/")) {
        rec.network.push({
          at: new Date().toISOString(),
          method: response.request().method(),
          path: url.pathname,
          status: response.status(),
        });
      }
    } catch {
      // Ignore non-HTTP responses.
    }
  });
  rec.activePage = page;
  await page.goto(state.baseUrl, { waitUntil: "domcontentloaded" });
  await waitForInitialOrgA(page);
  step(rec, "open production UI in headless Chromium", {
    baseUrl: state.baseUrl,
    initialOrganisation: SEEDED.orgA.name,
    initialRole: `Role: ${SEEDED.orgA.label}`,
  });
  return { browser, context, page };
}

async function closeSession(session, rec) {
  if (!session) {
    return;
  }
  if (rec.activePage === session.page) {
    rec.activePage = null;
  }
  await session.browser.close();
}

async function readUiState(page) {
  const text = async (testId) => {
    const locator = page.getByTestId(testId);
    if ((await locator.count()) === 0) {
      return null;
    }
    return normalizeText(await locator.innerText());
  };
  const rows =
    (await page.getByTestId("document-list").count()) > 0
      ? await page
          .getByTestId("document-list")
          .locator("tbody tr")
          .evaluateAll((elements) =>
            elements.map((element) => ({
              testId: element.getAttribute("data-testid"),
              text: (element.textContent ?? "").replace(/\s+/g, " ").trim(),
            })),
          )
      : [];
  const orgButtons = await page.locator('[data-testid^="org-switch-"]').evaluateAll((elements) =>
    elements.map((element) => ({
      testId: element.getAttribute("data-testid"),
      pressed: element.getAttribute("aria-pressed"),
      text: (element.textContent ?? "").replace(/\s+/g, " ").trim(),
    })),
  );
  const statusLocator = page.getByTestId("upload-status");
  const statusCount = await statusLocator.count();
  const uploadStatus =
    statusCount > 0
      ? {
          dataStatus: await statusLocator.getAttribute("data-status"),
          role: await statusLocator.getAttribute("role"),
          text: normalizeText(await statusLocator.innerText()),
        }
      : null;
  const viewerNotice = await text("viewer-notice");
  const emptyText = await text("documents-empty");
  return {
    organisation: await text("current-organisation"),
    role: await text("current-role"),
    uploadFormCount: await page.getByTestId("upload-form").count(),
    uploadButtonCount: await page.getByTestId("upload-button").count(),
    fileInputCount: await page.getByTestId("document-file-input").count(),
    viewerNotice,
    documentListCount: await page.getByTestId("document-list").count(),
    rows,
    emptyText,
    uploadStatus,
    orgButtons,
    signedInUser: await text("signed-in-user"),
  };
}

async function rawFetch(baseUrl, pathname, init = {}) {
  const headers = { Accept: "application/json", ...(init.headers ?? {}) };
  const response = await fetch(`${baseUrl}${pathname}`, {
    ...init,
    headers,
    redirect: "manual",
    signal: AbortSignal.timeout(8000),
  });
  const headerRecord = Object.fromEntries(response.headers.entries());
  const contentType = headerRecord["content-type"] ?? "";
  if (contentType.includes("application/json")) {
    const textBody = await response.text();
    let body = null;
    try {
      body = JSON.parse(textBody);
    } catch {
      body = null;
    }
    return {
      status: response.status,
      headers: headerRecord,
      contentType,
      body,
      text: textBody,
      bytes: null,
    };
  }
  const bytes = Buffer.from(await response.arrayBuffer());
  return {
    status: response.status,
    headers: headerRecord,
    contentType,
    body: null,
    text: null,
    bytes,
  };
}

function jsonHttpSummary(method, pathname, response) {
  return {
    method,
    path: pathname,
    status: response.status,
    contentType: response.contentType,
    body: response.body,
    text: response.body === null ? response.text : undefined,
  };
}

function downloadHttpSummary(pathname, response) {
  const headers = response.headers;
  return {
    method: "GET",
    path: pathname,
    status: response.status,
    headers: {
      "content-type": headers["content-type"] ?? null,
      "content-disposition": headers["content-disposition"] ?? null,
      "x-content-type-options": headers["x-content-type-options"] ?? null,
      "cache-control": headers["cache-control"] ?? null,
      "content-length": headers["content-length"] ?? null,
    },
    byteLength: response.bytes?.length ?? null,
    sha256: response.bytes ? sha256(response.bytes) : null,
  };
}

async function getJson(baseUrl, pathname) {
  return rawFetch(baseUrl, pathname, { method: "GET" });
}

async function postDocument(baseUrl, orgId, { name, mimeType, bytes }) {
  const form = new FormData();
  form.append("file", new Blob([new Uint8Array(bytes)], { type: mimeType }), name);
  const pathname = `/api/orgs/${orgId}/documents`;
  const response = await fetch(`${baseUrl}${pathname}`, {
    method: "POST",
    body: form,
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(10000),
  });
  const textBody = await response.text();
  let body = null;
  try {
    body = JSON.parse(textBody);
  } catch {
    body = null;
  }
  return {
    method: "POST",
    path: pathname,
    status: response.status,
    headers: Object.fromEntries(response.headers.entries()),
    body,
    text: textBody,
  };
}

function documentNamesFromApi(response) {
  return (response.body?.documents ?? []).map((doc) => doc.originalName);
}

function uiRowsContainAll(uiState, documents) {
  return documents.every((doc) => uiState.rows.some((row) => row.text.includes(doc.originalName)));
}

function recordDbSnapshot(rec, state, label) {
  const snapshot = dbSnapshot(state.dbPath);
  writeEvidenceJson(rec, `db/${rec.feature}-${label}.json`, snapshot);
  return snapshot;
}

function sameDocuments(left, right) {
  return JSON.stringify(left.documents) === JSON.stringify(right.documents);
}

async function driveOrgSwitch({ state, rec }) {
  const apiOrgABefore = await getJson(state.baseUrl, `/api/orgs/${SEEDED.orgA.id}/documents`);
  const apiOrgBBefore = await getJson(state.baseUrl, `/api/orgs/${SEEDED.orgB.id}/documents`);
  check(rec, "api: Organisation A list is readable", apiOrgABefore.status === 200, {
    status: apiOrgABefore.status,
    documents: apiOrgABefore.body,
  });
  check(rec, "api: Organisation B list is readable", apiOrgBBefore.status === 200, {
    status: apiOrgBBefore.status,
    documents: apiOrgBBefore.body,
  });
  writeEvidenceJson(rec, "http/org-switch-initial-lists.json", {
    orgA: jsonHttpSummary("GET", `/api/orgs/${SEEDED.orgA.id}/documents`, apiOrgABefore),
    orgB: jsonHttpSummary("GET", `/api/orgs/${SEEDED.orgB.id}/documents`, apiOrgBBefore),
  });
  const orgADocuments = apiOrgABefore.body?.documents ?? [];
  const orgBDocuments = apiOrgBBefore.body?.documents ?? [];
  const sampleDoc = orgBDocuments.find((doc) => doc.id === SEEDED.sampleDocument.id);
  check(
    rec,
    "seed: Organisation B has exactly the seeded sample document",
    Boolean(sampleDoc) && orgBDocuments.length === 1,
    {
      documents: orgBDocuments.map((doc) => ({
        id: doc.id,
        originalName: doc.originalName,
        mimeType: doc.mimeType,
      })),
    },
  );
  if (state.readiness?.checks) {
    const launchedEmpty = state.readiness.checks.some(
      (item) => item.id === "org-a-document-list" && item.detail?.count === 0,
    );
    if (launchedEmpty) {
      check(rec, "baseline: Organisation A started empty at launch", orgADocuments.length === 0, {
        count: orgADocuments.length,
      });
    }
  }

  const session = await openSession(state, rec);
  const { page } = session;
  try {
    let ui = await readUiState(page);
    check(
      rec,
      "ui: initial organisation is Organisation A",
      ui.organisation === SEEDED.orgA.name,
      ui.organisation,
    );
    check(rec, "ui: initial role is Uploader", ui.role === "Role: Uploader", ui.role);
    check(
      rec,
      "ui: uploader sees upload form and no viewer notice",
      ui.uploadFormCount === 1 &&
        ui.uploadButtonCount === 1 &&
        ui.fileInputCount === 1 &&
        ui.viewerNotice === null,
      {
        uploadFormCount: ui.uploadFormCount,
        uploadButtonCount: ui.uploadButtonCount,
        fileInputCount: ui.fileInputCount,
        viewerNotice: ui.viewerNotice,
      },
    );
    check(
      rec,
      "ui: Organisation A list matches its API and hides Organisation B sample",
      ui.rows.length === orgADocuments.length &&
        uiRowsContainAll(ui, orgADocuments) &&
        (await page
          .getByTestId("document-list")
          .getByText(SEEDED.sampleDocument.originalName)
          .count()) === 0,
      { rows: ui.rows, apiDocumentNames: documentNamesFromApi(apiOrgABefore) },
    );
    check(
      rec,
      "ui: initial org switch state marks only Organisation A pressed",
      ui.orgButtons.find((button) => button.testId === "org-switch-org-a")?.pressed === "true" &&
        ui.orgButtons.find((button) => button.testId === "org-switch-org-b")?.pressed === "false",
      ui.orgButtons,
    );
    writeEvidenceJson(rec, "data/org-switch-ui-initial.json", ui);
    await capture(page, rec, "org-switch-01-org-a-uploader");

    step(rec, "click Organisation B switch button", {
      selector: '[data-testid="org-switch-org-b"]',
    });
    await page.getByTestId("org-switch-org-b").click();
    await expect(page.getByTestId("current-organisation")).toHaveText(SEEDED.orgB.name);
    await expect(page.getByTestId("current-role")).toHaveText("Role: Viewer");
    await expect(page.getByTestId("viewer-notice")).toBeVisible();
    await expect(page.getByTestId(`document-row-${SEEDED.sampleDocument.id}`)).toBeVisible();
    ui = await readUiState(page);
    check(
      rec,
      "ui: switching changes selected organisation to Organisation B",
      ui.organisation === SEEDED.orgB.name,
      ui.organisation,
    );
    check(rec, "ui: switching changes role pill to Viewer", ui.role === "Role: Viewer", ui.role);
    check(
      rec,
      "ui: viewer sees read-only notice and no upload form controls",
      ui.viewerNotice?.includes("Read-only access") === true &&
        ui.viewerNotice.includes("Viewer") &&
        ui.viewerNotice.includes("Organisation B") &&
        ui.uploadFormCount === 0 &&
        ui.uploadButtonCount === 0 &&
        ui.fileInputCount === 0 &&
        (await page.getByRole("button", { name: "Upload document" }).count()) === 0,
      {
        viewerNotice: ui.viewerNotice,
        uploadFormCount: ui.uploadFormCount,
        uploadButtonCount: ui.uploadButtonCount,
        fileInputCount: ui.fileInputCount,
      },
    );
    check(
      rec,
      "ui: Organisation B list matches API, shows sample and hides Organisation A documents",
      ui.rows.length === orgBDocuments.length &&
        uiRowsContainAll(ui, orgBDocuments) &&
        (await page
          .getByTestId("document-list")
          .getByText(SEEDED.sampleDocument.originalName)
          .count()) > 0,
      { rows: ui.rows, apiOrgANames: documentNamesFromApi(apiOrgABefore) },
    );
    for (const doc of orgADocuments) {
      check(
        rec,
        `ui: Organisation A document "${doc.originalName}" is absent from Organisation B list`,
        (await page.getByTestId("document-list").getByText(doc.originalName).count()) === 0,
      );
    }
    await expect(page.getByTestId(`document-download-${SEEDED.sampleDocument.id}`)).toHaveAttribute(
      "href",
      `/api/orgs/${SEEDED.orgB.id}/documents/${SEEDED.sampleDocument.id}`,
    );
    check(
      rec,
      "ui: Organisation B switch is pressed and Organisation A is not",
      ui.orgButtons.find((button) => button.testId === "org-switch-org-b")?.pressed === "true" &&
        ui.orgButtons.find((button) => button.testId === "org-switch-org-a")?.pressed === "false",
      ui.orgButtons,
    );
    writeEvidenceJson(rec, "data/org-switch-ui-org-b.json", ui);
    await capture(page, rec, "org-switch-02-org-b-viewer");

    step(rec, "click Organisation A switch button", {
      selector: '[data-testid="org-switch-org-a"]',
    });
    await page.getByTestId("org-switch-org-a").click();
    await expect(page.getByTestId("current-organisation")).toHaveText(SEEDED.orgA.name);
    await expect(page.getByTestId("current-role")).toHaveText("Role: Uploader");
    await waitForDocumentsSettled(page);
    ui = await readUiState(page);
    check(
      rec,
      "ui: switching back restores Organisation A and Uploader role",
      ui.organisation === SEEDED.orgA.name && ui.role === "Role: Uploader",
      {
        organisation: ui.organisation,
        role: ui.role,
      },
    );
    check(
      rec,
      "ui: switching back restores uploader controls and hides viewer notice",
      ui.uploadFormCount === 1 &&
        ui.uploadButtonCount === 1 &&
        ui.fileInputCount === 1 &&
        ui.viewerNotice === null,
      {
        uploadFormCount: ui.uploadFormCount,
        uploadButtonCount: ui.uploadButtonCount,
        fileInputCount: ui.fileInputCount,
        viewerNotice: ui.viewerNotice,
      },
    );
    check(
      rec,
      "ui: returning to Organisation A restores only its own list and hides the sample",
      ui.rows.length === orgADocuments.length &&
        uiRowsContainAll(ui, orgADocuments) &&
        (await page
          .getByTestId("document-list")
          .getByText(SEEDED.sampleDocument.originalName)
          .count()) === 0,
      { rows: ui.rows, apiDocumentNames: documentNamesFromApi(apiOrgABefore) },
    );
    writeEvidenceJson(rec, "data/org-switch-ui-org-a-return.json", ui);
    await capture(page, rec, "org-switch-03-org-a-return");
  } finally {
    await closeSession(session, rec);
  }

  const nonMemberListPath = "/api/orgs/org-c/documents";
  const nonMemberList = await getJson(state.baseUrl, nonMemberListPath);
  const nonMemberPost = await postDocument(state.baseUrl, "org-c", {
    name: `non-member-${state.runId}.txt`,
    mimeType: "text/plain",
    bytes: Buffer.from(`Synthetic non-member upload attempt for ${state.runId}\n`, "utf8"),
  });
  check(
    rec,
    "api: non-member organisation list is rejected with 403 Forbidden",
    nonMemberList.status === 403 && nonMemberList.body?.error === "Forbidden",
    jsonHttpSummary("GET", nonMemberListPath, nonMemberList),
  );
  check(
    rec,
    "api: non-member organisation upload is rejected with 403 Forbidden",
    nonMemberPost.status === 403 && nonMemberPost.body?.error === "Forbidden",
    { status: nonMemberPost.status, body: nonMemberPost.body },
  );
  writeEvidenceJson(rec, "http/org-switch-non-member.json", {
    list: jsonHttpSummary("GET", nonMemberListPath, nonMemberList),
    upload: {
      method: nonMemberPost.method,
      path: nonMemberPost.path,
      status: nonMemberPost.status,
      body: nonMemberPost.body,
    },
  });
  rec.data = {
    orgADocumentNames: documentNamesFromApi(apiOrgABefore),
    orgBDocumentNames: documentNamesFromApi(apiOrgBBefore),
    nonMemberListStatus: nonMemberList.status,
    nonMemberUploadStatus: nonMemberPost.status,
  };
}

async function driveUploaderUpload({ state: initialState, rec }) {
  let state = initialState;
  let session = await openSession(state, rec);
  const { page } = session;
  const uploadName = `verify-upload-${Date.now()}.txt`;
  const uploadContent = `Synthetic verification upload for ${state.runId} at ${new Date().toISOString()}\n`;
  const uploadBytes = Buffer.from(uploadContent, "utf8");
  let uploadedDocument = null;

  try {
    const dbBefore = recordDbSnapshot(rec, state, "before");
    const apiOrgABefore = await getJson(state.baseUrl, `/api/orgs/${SEEDED.orgA.id}/documents`);
    const apiOrgBBefore = await getJson(state.baseUrl, `/api/orgs/${SEEDED.orgB.id}/documents`);
    check(
      rec,
      "baseline: Organisation A list is readable before upload",
      apiOrgABefore.status === 200,
      { status: apiOrgABefore.status, count: apiOrgABefore.body?.documents?.length ?? null },
    );
    writeEvidenceJson(rec, "http/uploader-before-lists.json", {
      orgA: jsonHttpSummary("GET", `/api/orgs/${SEEDED.orgA.id}/documents`, apiOrgABefore),
      orgB: jsonHttpSummary("GET", `/api/orgs/${SEEDED.orgB.id}/documents`, apiOrgBBefore),
    });
    step(rec, "select synthetic text file in uploader file input", {
      selector: '[data-testid="document-file-input"]',
      filename: uploadName,
      mimeType: "text/plain",
      byteLength: uploadBytes.length,
      sha256: sha256(uploadBytes),
    });
    await page.getByTestId("document-file-input").setInputFiles({
      name: uploadName,
      mimeType: "text/plain",
      buffer: uploadBytes,
    });
    await capture(page, rec, "uploader-upload-01-file-selected");

    step(rec, "click Upload document and wait for POST /api/orgs/org-a/documents", {
      selector: '[data-testid="upload-button"]',
    });
    const [uploadResponse] = await Promise.all([
      page.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          new URL(response.url()).pathname === `/api/orgs/${SEEDED.orgA.id}/documents`,
      ),
      page.getByTestId("upload-button").click(),
    ]);
    const uploadStatus = uploadResponse.status();
    const uploadBody = await uploadResponse.json();
    check(rec, "upload: POST /api/orgs/org-a/documents returns 201", uploadStatus === 201, {
      status: uploadStatus,
      body: uploadBody,
    });
    const document = uploadBody?.document;
    check(
      rec,
      "upload: response metadata matches synthetic text file",
      document?.originalName === uploadName &&
        document?.mimeType === "text/plain" &&
        document?.sizeBytes === uploadBytes.length &&
        document?.uploadedBy === SEEDED.userId &&
        typeof document?.id === "string",
      document,
    );
    if (!document?.id) {
      throw new Error("Upload response did not include a document id.");
    }
    uploadedDocument = {
      id: document.id,
      originalName: document.originalName,
      mimeType: document.mimeType,
      sizeBytes: document.sizeBytes,
      uploadedBy: document.uploadedBy,
      createdAt: document.createdAt,
      content: uploadContent,
    };

    const statusLocator = page.getByTestId("upload-status");
    await expect(statusLocator).toHaveAttribute("data-status", "success");
    await expect(statusLocator).toHaveAttribute("role", "status");
    await expect(statusLocator).toContainText(`Uploaded "${uploadName}" to ${SEEDED.orgA.name}.`);
    const rowLocator = page.getByTestId(`document-row-${document.id}`);
    await expect(rowLocator).toBeVisible();
    await expect(rowLocator).toContainText(uploadName);
    await expect(rowLocator).toContainText("text/plain");
    await expect(rowLocator).toContainText(`${uploadBytes.length} B`);
    await expect(page.getByTestId(`document-download-${document.id}`)).toHaveAttribute(
      "href",
      `/api/orgs/${SEEDED.orgA.id}/documents/${document.id}`,
    );
    await expect(
      page.getByTestId("document-list").getByText(SEEDED.sampleDocument.originalName),
    ).toHaveCount(0);
    const uiAfterUpload = await readUiState(page);
    check(
      rec,
      "ui: success alert and refreshed Organisation A list show the uploaded document without reload",
      uiAfterUpload.uploadStatus?.dataStatus === "success" &&
        uiAfterUpload.uploadStatus?.role === "status" &&
        uiAfterUpload.uploadStatus?.text === `Uploaded "${uploadName}" to ${SEEDED.orgA.name}.` &&
        uiAfterUpload.rows.some(
          (row) => row.testId === `document-row-${document.id}` && row.text.includes(uploadName),
        ),
      {
        uploadStatus: uiAfterUpload.uploadStatus,
        rows: uiAfterUpload.rows,
      },
    );
    writeEvidenceJson(rec, "data/uploader-upload-ui-after-success.json", uiAfterUpload);
    await capture(page, rec, "uploader-upload-02-success-list-refreshed");

    const dbAfter = recordDbSnapshot(rec, state, "after-upload");
    const dbDocument = dbAfter.documents.find((item) => item.id === document.id);
    check(
      rec,
      "db: uploaded bytes and metadata are stored in Organisation A",
      dbDocument?.organisationId === SEEDED.orgA.id &&
        dbDocument?.originalName === uploadName &&
        dbDocument?.mimeType === "text/plain" &&
        dbDocument?.sizeBytes === uploadBytes.length &&
        dbDocument?.contentLength === uploadBytes.length &&
        dbDocument?.contentSha256 === sha256(uploadBytes) &&
        dbDocument?.uploadedBy === SEEDED.userId,
      dbDocument,
    );
    check(
      rec,
      "db: upload adds exactly one document and leaves Organisation B seed unchanged",
      dbAfter.counts.documents === dbBefore.counts.documents + 1 &&
        dbAfter.documents.filter((item) => item.organisationId === SEEDED.orgB.id).length === 1 &&
        dbAfter.documents.filter((item) => item.id === SEEDED.sampleDocument.id).length === 1,
      {
        before: dbBefore.counts,
        after: dbAfter.counts,
      },
    );

    const apiOrgAAfter = await getJson(state.baseUrl, `/api/orgs/${SEEDED.orgA.id}/documents`);
    const apiOrgBAfter = await getJson(state.baseUrl, `/api/orgs/${SEEDED.orgB.id}/documents`);
    check(
      rec,
      "api: Organisation A list now includes the uploaded document",
      apiOrgAAfter.status === 200 &&
        (apiOrgAAfter.body?.documents ?? []).some(
          (doc) => doc.id === document.id && doc.originalName === uploadName,
        ),
      documentNamesFromApi(apiOrgAAfter),
    );
    check(
      rec,
      "api: Organisation B list remains isolated from the Organisation A upload",
      apiOrgBAfter.status === 200 &&
        (apiOrgBAfter.body?.documents ?? []).length === 1 &&
        (apiOrgBAfter.body?.documents ?? []).every((doc) => doc.id !== document.id) &&
        (apiOrgBAfter.body?.documents ?? [])[0]?.id === SEEDED.sampleDocument.id,
      documentNamesFromApi(apiOrgBAfter),
    );
    writeEvidenceJson(rec, "http/uploader-after-lists.json", {
      orgA: jsonHttpSummary("GET", `/api/orgs/${SEEDED.orgA.id}/documents`, apiOrgAAfter),
      orgB: jsonHttpSummary("GET", `/api/orgs/${SEEDED.orgB.id}/documents`, apiOrgBAfter),
    });

    const downloadPath = `/api/orgs/${SEEDED.orgA.id}/documents/${document.id}`;
    const download = await rawFetch(state.baseUrl, downloadPath, { method: "GET" });
    check(
      rec,
      "http: uploaded document downloads as attachment with matching bytes and nosniff",
      download.status === 200 &&
        download.bytes?.equals(uploadBytes) === true &&
        download.headers["content-type"] === "text/plain" &&
        (download.headers["content-disposition"] ?? "").startsWith(
          `attachment; filename="${uploadName}"`,
        ) &&
        download.headers["x-content-type-options"] === "nosniff",
      downloadHttpSummary(downloadPath, download),
    );
    writeEvidenceJson(
      rec,
      "http/uploader-download.json",
      downloadHttpSummary(downloadPath, download),
    );

    const crossPath = `/api/orgs/${SEEDED.orgB.id}/documents/${document.id}`;
    const crossResponse = await getJson(state.baseUrl, crossPath);
    const reverseCrossPath = `/api/orgs/${SEEDED.orgA.id}/documents/${SEEDED.sampleDocument.id}`;
    const reverseCrossResponse = await getJson(state.baseUrl, reverseCrossPath);
    check(
      rec,
      "http: cross-organisation lookup returns generic 404 in both directions",
      crossResponse.status === 404 &&
        crossResponse.body?.error === "Document not found." &&
        reverseCrossResponse.status === 404 &&
        reverseCrossResponse.body?.error === "Document not found.",
      {
        orgBLookupOfOrgADoc: jsonHttpSummary("GET", crossPath, crossResponse),
        orgALookupOfOrgBDoc: jsonHttpSummary("GET", reverseCrossPath, reverseCrossResponse),
      },
    );
    writeEvidenceJson(rec, "http/uploader-cross-org-404.json", {
      orgBLookupOfOrgADoc: jsonHttpSummary("GET", crossPath, crossResponse),
      orgALookupOfOrgBDoc: jsonHttpSummary("GET", reverseCrossPath, reverseCrossResponse),
    });

    step(rec, "click Organisation B switch and confirm uploaded document is isolated", {
      selector: '[data-testid="org-switch-org-b"]',
    });
    await page.getByTestId("org-switch-org-b").click();
    await expect(page.getByTestId("current-organisation")).toHaveText(SEEDED.orgB.name);
    await expect(page.getByTestId(`document-row-${SEEDED.sampleDocument.id}`)).toBeVisible();
    await expect(page.getByTestId("document-list").getByText(uploadName)).toHaveCount(0);
    await expect(
      page.getByTestId("document-list").getByText(SEEDED.sampleDocument.originalName),
    ).toBeVisible();
    await capture(page, rec, "uploader-upload-03-org-b-isolated");

    await page.getByTestId("org-switch-org-a").click();
    await expect(page.getByTestId("current-organisation")).toHaveText(SEEDED.orgA.name);
    await expect(page.getByTestId(`document-row-${document.id}`)).toBeVisible();
    await expect(page.getByTestId("document-list").getByText(uploadName)).toBeVisible();

    step(rec, "close browser before genuine fresh-process server restart", {
      reason: "avoid open connections during restart",
    });
    await closeSession(session, rec);
    session = null;

    const restarted = await restartRun(state, { evidenceLabel: "uploader-upload" });
    state = restarted.state;
    check(
      rec,
      "restart: fresh server process is ready on the same database",
      restarted.record.status === "ready" && state.pid !== restarted.record.oldPid,
      {
        oldPid: restarted.record.oldPid,
        newPid: state.pid,
        oldPort: restarted.record.oldPort,
        newPort: state.port,
        readinessOk: restarted.record.readiness?.ok,
        dbCounts: restarted.record.dbCounts,
      },
    );
    check(
      rec,
      "restart: seeded rows remain idempotent (1 user, 2 organisations, 2 memberships, 1 sample)",
      restarted.record.dbCheck?.ok === true,
      restarted.record.dbCheck?.checks,
    );
    step(rec, "restart evidence written", {
      file: "restart-1.json",
      newPid: state.pid,
      newPort: state.port,
      newBaseUrl: state.baseUrl,
    });

    const restartedSession = await openSession(state, rec);
    session = restartedSession;
    const restartedPage = restartedSession.page;
    try {
      await expect(restartedPage.getByTestId("current-organisation")).toHaveText(SEEDED.orgA.name);
      await expect(restartedPage.getByTestId("current-role")).toHaveText("Role: Uploader");
      await expect(restartedPage.getByTestId(`document-row-${document.id}`)).toBeVisible();
      await expect(restartedPage.getByTestId(`document-row-${document.id}`)).toContainText(
        uploadName,
      );
      await expect(restartedPage.getByTestId("document-list").getByText(uploadName)).toBeVisible();
      const uiAfterRestart = await readUiState(restartedPage);
      check(
        rec,
        "ui: after restart Organisation A still lists the uploaded document",
        uiAfterRestart.rows.some(
          (row) => row.testId === `document-row-${document.id}` && row.text.includes(uploadName),
        ),
        uiAfterRestart.rows,
      );
      writeEvidenceJson(rec, "data/uploader-ui-after-restart.json", uiAfterRestart);
      await capture(restartedPage, rec, "uploader-upload-04-after-restart");

      const dbAfterRestart = recordDbSnapshot(rec, state, "after-restart");
      const persisted = dbAfterRestart.documents.find((item) => item.id === document.id);
      check(
        rec,
        "db: uploaded metadata and bytes survive restart and seeds are not duplicated",
        persisted?.organisationId === SEEDED.orgA.id &&
          persisted?.originalName === uploadName &&
          persisted?.contentLength === uploadBytes.length &&
          persisted?.contentSha256 === sha256(uploadBytes) &&
          dbAfterRestart.counts.users === 1 &&
          dbAfterRestart.counts.organisations === 2 &&
          dbAfterRestart.counts.memberships === 2 &&
          dbAfterRestart.counts.sampleDocuments === 1 &&
          dbAfterRestart.counts.documents === dbAfter.counts.documents,
        {
          persisted,
          countsBeforeRestart: dbAfter.counts,
          countsAfterRestart: dbAfterRestart.counts,
        },
      );

      const restartedList = await getJson(state.baseUrl, `/api/orgs/${SEEDED.orgA.id}/documents`);
      const restartedSampleList = await getJson(
        state.baseUrl,
        `/api/orgs/${SEEDED.orgB.id}/documents`,
      );
      check(
        rec,
        "api: after restart Organisation A still lists the document and Organisation B has one sample",
        restartedList.status === 200 &&
          (restartedList.body?.documents ?? []).some((doc) => doc.id === document.id) &&
          restartedSampleList.status === 200 &&
          (restartedSampleList.body?.documents ?? []).length === 1 &&
          (restartedSampleList.body?.documents ?? [])[0]?.id === SEEDED.sampleDocument.id,
        {
          orgADocumentNames: documentNamesFromApi(restartedList),
          orgBDocumentNames: documentNamesFromApi(restartedSampleList),
        },
      );
      const restartedDownloadPath = `/api/orgs/${SEEDED.orgA.id}/documents/${document.id}`;
      const restartedDownload = await rawFetch(state.baseUrl, restartedDownloadPath, {
        method: "GET",
      });
      check(
        rec,
        "http: after restart downloaded bytes match the original synthetic upload",
        restartedDownload.status === 200 &&
          restartedDownload.bytes?.equals(uploadBytes) === true &&
          (restartedDownload.headers["content-disposition"] ?? "").startsWith(
            `attachment; filename="${uploadName}"`,
          ),
        downloadHttpSummary(restartedDownloadPath, restartedDownload),
      );
      writeEvidenceJson(rec, "http/uploader-after-restart.json", {
        listOrgA: jsonHttpSummary("GET", `/api/orgs/${SEEDED.orgA.id}/documents`, restartedList),
        listOrgB: jsonHttpSummary(
          "GET",
          `/api/orgs/${SEEDED.orgB.id}/documents`,
          restartedSampleList,
        ),
        download: downloadHttpSummary(restartedDownloadPath, restartedDownload),
      });
    } finally {
      await closeSession(session, rec);
      session = null;
    }
  } finally {
    await closeSession(session, rec);
  }

  rec.data = {
    uploadedDocument: {
      id: uploadedDocument.id,
      originalName: uploadedDocument.originalName,
      mimeType: uploadedDocument.mimeType,
      sizeBytes: uploadedDocument.sizeBytes,
      contentSha256: sha256(uploadBytes),
    },
    finalServer: {
      pid: state.pid,
      port: state.port,
      baseUrl: state.baseUrl,
      restarts: state.restarts.length,
    },
  };
  return { uploadedDocument };
}

async function driveViewerReadonly({ state, rec }) {
  const session = await openSession(state, rec);
  const { page } = session;
  try {
    const dbBefore = recordDbSnapshot(rec, state, "before");
    const apiOrgBBefore = await getJson(state.baseUrl, `/api/orgs/${SEEDED.orgB.id}/documents`);
    check(rec, "baseline: Organisation B list is readable", apiOrgBBefore.status === 200, {
      status: apiOrgBBefore.status,
      documents: apiOrgBBefore.body,
    });

    step(rec, "click Organisation B switch button to enter viewer organisation", {
      selector: '[data-testid="org-switch-org-b"]',
    });
    await page.getByTestId("org-switch-org-b").click();
    await expect(page.getByTestId("current-organisation")).toHaveText(SEEDED.orgB.name);
    await expect(page.getByTestId("current-role")).toHaveText("Role: Viewer");
    await expect(page.getByTestId("viewer-notice")).toBeVisible();
    await expect(page.getByTestId(`document-row-${SEEDED.sampleDocument.id}`)).toBeVisible();
    const viewerNotice = normalizeText(await page.getByTestId("viewer-notice").innerText());
    const expectedNotice =
      "Read-only access: you are a Viewer in Organisation B. You can view and download documents, but only Uploaders can upload.";
    check(
      rec,
      "ui: viewer read-only notice names viewer role and Organisation B",
      viewerNotice === expectedNotice,
      viewerNotice,
    );
    check(
      rec,
      "ui: viewer has no upload form, upload button or file input",
      (await page.getByTestId("upload-form").count()) === 0 &&
        (await page.getByTestId("upload-button").count()) === 0 &&
        (await page.getByTestId("document-file-input").count()) === 0 &&
        (await page.getByRole("button", { name: "Upload document" }).count()) === 0,
      {
        uploadFormCount: await page.getByTestId("upload-form").count(),
        uploadButtonCount: await page.getByTestId("upload-button").count(),
        fileInputCount: await page.getByTestId("document-file-input").count(),
      },
    );
    await expect(page.getByTestId(`document-download-${SEEDED.sampleDocument.id}`)).toHaveAttribute(
      "href",
      `/api/orgs/${SEEDED.orgB.id}/documents/${SEEDED.sampleDocument.id}`,
    );
    const uiBeforeAttempt = await readUiState(page);
    writeEvidenceJson(rec, "data/viewer-readonly-ui.json", uiBeforeAttempt);
    await capture(page, rec, "viewer-readonly-01-org-b-read-only");

    const attemptedName = `viewer-blocked-${Date.now()}.txt`;
    const attemptedBytes = Buffer.from(
      `Synthetic viewer upload attempt for ${state.runId}\n`,
      "utf8",
    );
    step(rec, "send direct multipart POST to Organisation B while the UI exposes no upload form", {
      method: "POST",
      path: `/api/orgs/${SEEDED.orgB.id}/documents`,
      filename: attemptedName,
      mimeType: "text/plain",
    });
    const rejected = await postDocument(state.baseUrl, SEEDED.orgB.id, {
      name: attemptedName,
      mimeType: "text/plain",
      bytes: attemptedBytes,
    });
    check(
      rec,
      "api: direct viewer POST is rejected with 403 uploader-role error",
      rejected.status === 403 && rejected.body?.error === "Uploading requires the uploader role.",
      { status: rejected.status, body: rejected.body },
    );
    writeEvidenceJson(rec, "http/viewer-direct-post-403.json", {
      method: rejected.method,
      path: rejected.path,
      status: rejected.status,
      body: rejected.body,
      attemptedFilename: attemptedName,
    });

    const dbAfter = recordDbSnapshot(rec, state, "after-rejected-post");
    check(
      rec,
      "db: rejected viewer POST stores no row or bytes",
      sameDocuments(dbBefore, dbAfter) &&
        !dbAfter.documents.some((doc) => doc.originalName === attemptedName) &&
        dbAfter.documents.filter((doc) => doc.organisationId === SEEDED.orgB.id).length === 1,
      {
        beforeCounts: dbBefore.counts,
        afterCounts: dbAfter.counts,
      },
    );
    const apiOrgBAfter = await getJson(state.baseUrl, `/api/orgs/${SEEDED.orgB.id}/documents`);
    check(
      rec,
      "api: Organisation B list is unchanged after rejected viewer POST",
      apiOrgBAfter.status === 200 &&
        JSON.stringify(apiOrgBAfter.body?.documents ?? []) ===
          JSON.stringify(apiOrgBBefore.body?.documents ?? []) &&
        !documentNamesFromApi(apiOrgBAfter).includes(attemptedName),
      documentNamesFromApi(apiOrgBAfter),
    );
    writeEvidenceJson(
      rec,
      "http/viewer-after-list.json",
      jsonHttpSummary("GET", `/api/orgs/${SEEDED.orgB.id}/documents`, apiOrgBAfter),
    );

    const uiAfterAttempt = await readUiState(page);
    check(
      rec,
      "ui: viewer page remains read-only and unchanged after rejected POST",
      uiAfterAttempt.organisation === SEEDED.orgB.name &&
        uiAfterAttempt.role === "Role: Viewer" &&
        uiAfterAttempt.uploadFormCount === 0 &&
        uiAfterAttempt.viewerNotice === expectedNotice &&
        uiAfterAttempt.uploadStatus === null,
      uiAfterAttempt,
    );
    await expect(page.getByTestId("document-list").getByText(attemptedName)).toHaveCount(0);
    writeEvidenceJson(rec, "data/viewer-readonly-ui-after-rejected-post.json", uiAfterAttempt);
    await capture(page, rec, "viewer-readonly-02-after-server-403");

    await page.getByTestId("org-switch-org-a").click();
    await expect(page.getByTestId("current-organisation")).toHaveText(SEEDED.orgA.name);
    await expect(page.getByTestId("upload-form")).toBeVisible();
    await expect(page.getByTestId("viewer-notice")).toHaveCount(0);
    step(rec, "switch back to Organisation A and confirm uploader form returns", {
      selector: '[data-testid="org-switch-org-a"]',
    });
  } finally {
    await closeSession(session, rec);
  }

  rec.data = {
    viewerNoticeExpected:
      "Read-only access: you are a Viewer in Organisation B. You can view and download documents, but only Uploaders can upload.",
    directViewerPostStatus: 403,
    rejectedFilename: rec.steps.find((item) => item.action.includes("direct multipart POST"))
      ?.detail?.filename,
  };
}

async function driveSafeDownload({ state, rec, fixtures }) {
  let documentFixture = fixtures?.uploaded ?? null;
  if (documentFixture) {
    const list = await getJson(state.baseUrl, `/api/orgs/${SEEDED.orgA.id}/documents`);
    const existing = (list.body?.documents ?? []).find((doc) => doc.id === documentFixture.id);
    check(
      rec,
      "precondition: uploaded Organisation A fixture from earlier flow is still listed",
      list.status === 200 && Boolean(existing),
      { status: list.status, documentId: documentFixture.id },
    );
  } else {
    const fixtureName = `verify-download-fixture-${Date.now()}.txt`;
    const fixtureContent = `Synthetic safe-download fixture for ${state.runId} at ${new Date().toISOString()}\n`;
    const fixtureBytes = Buffer.from(fixtureContent, "utf8");
    step(rec, "seed Organisation A download fixture through the public upload API", {
      method: "POST",
      path: `/api/orgs/${SEEDED.orgA.id}/documents`,
      filename: fixtureName,
      mimeType: "text/plain",
      byteLength: fixtureBytes.length,
    });
    const fixtureResponse = await postDocument(state.baseUrl, SEEDED.orgA.id, {
      name: fixtureName,
      mimeType: "text/plain",
      bytes: fixtureBytes,
    });
    check(
      rec,
      "setup: public API upload creates an Organisation A text fixture",
      fixtureResponse.status === 201 &&
        fixtureResponse.body?.document?.originalName === fixtureName,
      { status: fixtureResponse.status, body: fixtureResponse.body },
    );
    documentFixture = {
      id: fixtureResponse.body.document.id,
      originalName: fixtureResponse.body.document.originalName,
      mimeType: fixtureResponse.body.document.mimeType,
      sizeBytes: fixtureResponse.body.document.sizeBytes,
      content: fixtureContent,
    };
    writeEvidenceJson(rec, "http/safe-download-fixture-upload.json", {
      method: fixtureResponse.method,
      path: fixtureResponse.path,
      status: fixtureResponse.status,
      body: fixtureResponse.body,
    });
  }

  const fixtureBytes = Buffer.from(documentFixture.content, "utf8");
  const fixtureSha = sha256(fixtureBytes);
  const sampleBytes = Buffer.from(SEEDED.sampleDocument.content, "utf8");
  const dbBefore = recordDbSnapshot(rec, state, "before");
  const dbFixture = dbBefore.documents.find((doc) => doc.id === documentFixture.id);
  check(
    rec,
    "precondition: Organisation A fixture exists in the scratch database with matching bytes",
    dbFixture?.organisationId === SEEDED.orgA.id &&
      dbFixture?.contentLength === fixtureBytes.length &&
      dbFixture?.contentSha256 === fixtureSha,
    dbFixture ?? null,
  );
  check(
    rec,
    "precondition: seeded sample document exists in Organisation B database rows",
    dbBefore.documents.filter((doc) => doc.id === SEEDED.sampleDocument.id).length === 1,
  );

  const session = await openSession(state, rec);
  const { page } = session;
  try {
    step(rec, "click Organisation B switch to download the seeded sample", {
      selector: '[data-testid="org-switch-org-b"]',
    });
    await page.getByTestId("org-switch-org-b").click();
    await expect(page.getByTestId("current-organisation")).toHaveText(SEEDED.orgB.name);
    await expect(page.getByTestId(`document-row-${SEEDED.sampleDocument.id}`)).toBeVisible();
    await expect(
      page.getByTestId("document-list").getByText(documentFixture.originalName),
    ).toHaveCount(0);
    await capture(page, rec, "safe-download-01-org-b-sample");

    step(rec, "click Download sample-welcome.txt and capture browser download", {
      selector: `[data-testid="document-download-${SEEDED.sampleDocument.id}"]`,
      accessibleName: `Download ${SEEDED.sampleDocument.originalName}`,
    });
    const [sampleDownload] = await Promise.all([
      page.waitForEvent("download"),
      page.getByTestId(`document-download-${SEEDED.sampleDocument.id}`).click(),
    ]);
    const sampleSuggested = sampleDownload.suggestedFilename();
    const sampleSavePath = path.join(
      rec.evidenceDir,
      "downloads",
      "org-b-seeded-sample-welcome.txt",
    );
    ensureDir(path.dirname(sampleSavePath));
    await sampleDownload.saveAs(sampleSavePath);
    const sampleFailure = await sampleDownload.failure();
    const sampleDownloadedBytes = fs.readFileSync(sampleSavePath);
    addArtifact(rec, "download", sampleSavePath);
    check(
      rec,
      "ui: browser download of Organisation B sample has expected filename and exact seed bytes",
      sampleSuggested === SEEDED.sampleDocument.originalName &&
        sampleFailure === null &&
        sampleDownloadedBytes.equals(sampleBytes),
      {
        suggestedFilename: sampleSuggested,
        failure: sampleFailure,
        byteLength: sampleDownloadedBytes.length,
        sha256: sha256(sampleDownloadedBytes),
        artifact: relativeToEvidence(rec, sampleSavePath),
      },
    );

    const sampleHttpPath = `/api/orgs/${SEEDED.orgB.id}/documents/${SEEDED.sampleDocument.id}`;
    const sampleHttp = await rawFetch(state.baseUrl, sampleHttpPath, { method: "GET" });
    const sampleHttpSummary = downloadHttpSummary(sampleHttpPath, sampleHttp);
    check(
      rec,
      "http: Organisation B sample download has attachment, nosniff, no-store headers and exact bytes",
      sampleHttp.status === 200 &&
        sampleHttp.bytes?.equals(sampleBytes) === true &&
        sampleHttp.headers["content-type"] === "text/plain" &&
        (sampleHttp.headers["content-disposition"] ?? "").startsWith(
          `attachment; filename="${SEEDED.sampleDocument.originalName}"`,
        ) &&
        sampleHttp.headers["x-content-type-options"] === "nosniff" &&
        sampleHttp.headers["cache-control"] === "no-store",
      sampleHttpSummary,
    );
    writeEvidenceJson(rec, "http/safe-download-org-b-sample.json", sampleHttpSummary);

    step(rec, "click Organisation A switch to download the uploaded text fixture", {
      selector: '[data-testid="org-switch-org-a"]',
    });
    await page.getByTestId("org-switch-org-a").click();
    await expect(page.getByTestId("current-organisation")).toHaveText(SEEDED.orgA.name);
    await expect(page.getByTestId(`document-row-${documentFixture.id}`)).toBeVisible();
    await expect(
      page.getByTestId("document-list").getByText(SEEDED.sampleDocument.originalName),
    ).toHaveCount(0);
    await capture(page, rec, "safe-download-02-org-a-document");

    step(rec, `click Download ${documentFixture.originalName} and capture browser download`, {
      selector: `[data-testid="document-download-${documentFixture.id}"]`,
      accessibleName: `Download ${documentFixture.originalName}`,
    });
    const [fixtureDownload] = await Promise.all([
      page.waitForEvent("download"),
      page.getByTestId(`document-download-${documentFixture.id}`).click(),
    ]);
    const fixtureSuggested = fixtureDownload.suggestedFilename();
    const fixtureSavePath = path.join(rec.evidenceDir, "downloads", "org-a-uploaded-fixture.txt");
    ensureDir(path.dirname(fixtureSavePath));
    await fixtureDownload.saveAs(fixtureSavePath);
    const fixtureFailure = await fixtureDownload.failure();
    const fixtureDownloadedBytes = fs.readFileSync(fixtureSavePath);
    addArtifact(rec, "download", fixtureSavePath);
    check(
      rec,
      "ui: browser download of Organisation A fixture has expected filename and exact uploaded bytes",
      fixtureSuggested === documentFixture.originalName &&
        fixtureFailure === null &&
        fixtureDownloadedBytes.equals(fixtureBytes),
      {
        suggestedFilename: fixtureSuggested,
        failure: fixtureFailure,
        byteLength: fixtureDownloadedBytes.length,
        sha256: sha256(fixtureDownloadedBytes),
        artifact: relativeToEvidence(rec, fixtureSavePath),
      },
    );

    const fixtureHttpPath = `/api/orgs/${SEEDED.orgA.id}/documents/${documentFixture.id}`;
    const fixtureHttp = await rawFetch(state.baseUrl, fixtureHttpPath, { method: "GET" });
    const fixtureHttpSummary = downloadHttpSummary(fixtureHttpPath, fixtureHttp);
    check(
      rec,
      "http: Organisation A fixture download has attachment, nosniff headers and exact uploaded bytes",
      fixtureHttp.status === 200 &&
        fixtureHttp.bytes?.equals(fixtureBytes) === true &&
        (fixtureHttp.headers["content-type"] ?? "").startsWith("text/plain") &&
        (fixtureHttp.headers["content-disposition"] ?? "").startsWith(
          `attachment; filename="${documentFixture.originalName}"`,
        ) &&
        fixtureHttp.headers["x-content-type-options"] === "nosniff",
      fixtureHttpSummary,
    );
    writeEvidenceJson(rec, "http/safe-download-org-a-fixture.json", fixtureHttpSummary);

    const crossOrgAPath = `/api/orgs/${SEEDED.orgB.id}/documents/${documentFixture.id}`;
    const crossOrgA = await getJson(state.baseUrl, crossOrgAPath);
    const crossOrgBPath = `/api/orgs/${SEEDED.orgA.id}/documents/${SEEDED.sampleDocument.id}`;
    const crossOrgB = await getJson(state.baseUrl, crossOrgBPath);
    const missingPath = `/api/orgs/${SEEDED.orgB.id}/documents/missing-${state.runId}`;
    const missing = await getJson(state.baseUrl, missingPath);
    check(
      rec,
      "http: cross-organisation document IDs return 404 with the same generic body as a missing document",
      crossOrgA.status === 404 &&
        crossOrgB.status === 404 &&
        missing.status === 404 &&
        crossOrgA.body?.error === "Document not found." &&
        crossOrgB.body?.error === "Document not found." &&
        JSON.stringify(crossOrgA.body) === JSON.stringify(missing.body) &&
        JSON.stringify(crossOrgB.body) === JSON.stringify(missing.body),
      {
        orgBRequestForOrgADoc: jsonHttpSummary("GET", crossOrgAPath, crossOrgA),
        orgARequestForOrgBSample: jsonHttpSummary("GET", crossOrgBPath, crossOrgB),
        missingDocument: jsonHttpSummary("GET", missingPath, missing),
      },
    );
    writeEvidenceJson(rec, "http/safe-download-cross-org-404.json", {
      orgBRequestForOrgADoc: jsonHttpSummary("GET", crossOrgAPath, crossOrgA),
      orgARequestForOrgBSample: jsonHttpSummary("GET", crossOrgBPath, crossOrgB),
      missingDocument: jsonHttpSummary("GET", missingPath, missing),
    });
  } finally {
    await closeSession(session, rec);
  }

  const dbAfter = recordDbSnapshot(rec, state, "after");
  check(
    rec,
    "db: downloads do not mutate documents or seed counts",
    sameDocuments(dbBefore, dbAfter) && dbAfter.counts.documents === dbBefore.counts.documents,
    { before: dbBefore.counts, after: dbAfter.counts },
  );

  rec.data = {
    fixtureDocument: {
      id: documentFixture.id,
      originalName: documentFixture.originalName,
      mimeType: documentFixture.mimeType,
      byteLength: fixtureBytes.length,
      sha256: fixtureSha,
      source: fixtures?.uploaded ? "uploader-upload UI upload" : "public API setup",
    },
    sampleDocument: {
      id: SEEDED.sampleDocument.id,
      originalName: SEEDED.sampleDocument.originalName,
      byteLength: sampleBytes.length,
      sha256: sha256(sampleBytes),
    },
    downloads: {
      orgB: "downloads/org-b-seeded-sample-welcome.txt",
      orgA: "downloads/org-a-uploaded-fixture.txt",
    },
  };
}

async function driveUploadFailure({ state, rec }) {
  const session = await openSession(state, rec);
  const { page } = session;
  try {
    const dbBefore = recordDbSnapshot(rec, state, "before");
    const apiOrgABefore = await getJson(state.baseUrl, `/api/orgs/${SEEDED.orgA.id}/documents`);
    check(
      rec,
      "baseline: Organisation A list is readable before invalid uploads",
      apiOrgABefore.status === 200,
      {
        status: apiOrgABefore.status,
      },
    );

    const invalidName = `verify-invalid-${Date.now()}.exe`;
    const invalidBytes = Buffer.from(`Synthetic disallowed upload for ${state.runId}\n`, "utf8");
    const expectedInvalidError = "Unsupported file type. Allowed types are PDF, TXT, PNG and JPEG.";
    step(rec, "select disallowed .exe file in uploader file input", {
      selector: '[data-testid="document-file-input"]',
      filename: invalidName,
      mimeType: "application/octet-stream",
      byteLength: invalidBytes.length,
    });
    await page.getByTestId("document-file-input").setInputFiles({
      name: invalidName,
      mimeType: "application/octet-stream",
      buffer: invalidBytes,
    });
    await capture(page, rec, "upload-failure-01-file-selected");

    step(rec, "click Upload document for disallowed .exe and wait for POST response", {
      selector: '[data-testid="upload-button"]',
    });
    const [invalidResponse] = await Promise.all([
      page.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          new URL(response.url()).pathname === `/api/orgs/${SEEDED.orgA.id}/documents`,
      ),
      page.getByTestId("upload-button").click(),
    ]);
    const invalidStatus = invalidResponse.status();
    const invalidBody = await invalidResponse.json();
    check(
      rec,
      "upload: disallowed .exe returns 400 with the allowlist error",
      invalidStatus === 400 && invalidBody?.error === expectedInvalidError,
      { status: invalidStatus, body: invalidBody },
    );
    const statusLocator = page.getByTestId("upload-status");
    await expect(statusLocator).toHaveAttribute("data-status", "error");
    await expect(statusLocator).toHaveAttribute("role", "alert");
    await expect(statusLocator).toContainText("Upload failed");
    await expect(statusLocator).toContainText(expectedInvalidError);
    await expect(page.getByTestId("current-organisation")).toHaveText(SEEDED.orgA.name);
    await expect(page.getByTestId("current-role")).toHaveText("Role: Uploader");
    await expect(page.getByTestId("upload-button")).toBeEnabled();
    await expect(page.getByTestId("document-list").getByText(invalidName)).toHaveCount(0);
    const uiAfterInvalid = await readUiState(page);
    check(
      rec,
      "ui: invalid upload shows error alert, keeps uploader enabled and leaves list unchanged",
      uiAfterInvalid.uploadStatus?.dataStatus === "error" &&
        uiAfterInvalid.uploadStatus?.role === "alert" &&
        uiAfterInvalid.uploadStatus?.text === `Upload failed: ${expectedInvalidError}` &&
        uiAfterInvalid.rows.every((row) => !row.text.includes(invalidName)),
      {
        uploadStatus: uiAfterInvalid.uploadStatus,
        rows: uiAfterInvalid.rows,
      },
    );
    writeEvidenceJson(rec, "data/upload-failure-ui-after-invalid-exe.json", uiAfterInvalid);
    writeEvidenceJson(rec, "http/upload-failure-invalid-exe.json", {
      method: "POST",
      path: `/api/orgs/${SEEDED.orgA.id}/documents`,
      filename: invalidName,
      status: invalidStatus,
      body: invalidBody,
    });
    await capture(page, rec, "upload-failure-02-server-error-state");

    const mismatchName = `verify-mismatch-${Date.now()}.pdf`;
    const mismatchBytes = Buffer.from(`Synthetic MIME mismatch for ${state.runId}\n`, "utf8");
    const expectedMismatchError = "File extension does not match the declared file type.";
    step(rec, "select MIME/extension mismatch (.pdf declared as text/plain)", {
      selector: '[data-testid="document-file-input"]',
      filename: mismatchName,
      mimeType: "text/plain",
      byteLength: mismatchBytes.length,
    });
    await page.getByTestId("document-file-input").setInputFiles({
      name: mismatchName,
      mimeType: "text/plain",
      buffer: mismatchBytes,
    });
    const [mismatchResponse] = await Promise.all([
      page.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          new URL(response.url()).pathname === `/api/orgs/${SEEDED.orgA.id}/documents`,
      ),
      page.getByTestId("upload-button").click(),
    ]);
    const mismatchStatus = mismatchResponse.status();
    const mismatchBody = await mismatchResponse.json();
    check(
      rec,
      "upload: MIME/extension mismatch returns 400 with the mismatch error",
      mismatchStatus === 400 && mismatchBody?.error === expectedMismatchError,
      { status: mismatchStatus, body: mismatchBody },
    );
    await expect(statusLocator).toHaveAttribute("data-status", "error");
    await expect(statusLocator).toHaveAttribute("role", "alert");
    await expect(statusLocator).toContainText(expectedMismatchError);
    await expect(page.getByTestId("upload-button")).toBeEnabled();
    await expect(page.getByTestId("document-list").getByText(mismatchName)).toHaveCount(0);
    const uiAfterMismatch = await readUiState(page);
    check(
      rec,
      "ui: second invalid upload replaces the error state and never adds a row",
      uiAfterMismatch.uploadStatus?.dataStatus === "error" &&
        uiAfterMismatch.uploadStatus?.role === "alert" &&
        uiAfterMismatch.uploadStatus?.text === `Upload failed: ${expectedMismatchError}` &&
        uiAfterMismatch.rows.every(
          (row) => !row.text.includes(invalidName) && !row.text.includes(mismatchName),
        ),
      {
        uploadStatus: uiAfterMismatch.uploadStatus,
        rows: uiAfterMismatch.rows,
      },
    );
    writeEvidenceJson(rec, "data/upload-failure-ui-after-mismatch.json", uiAfterMismatch);
    writeEvidenceJson(rec, "http/upload-failure-mismatch.json", {
      method: "POST",
      path: `/api/orgs/${SEEDED.orgA.id}/documents`,
      filename: mismatchName,
      mimeType: "text/plain",
      status: mismatchStatus,
      body: mismatchBody,
    });
    await capture(page, rec, "upload-failure-03-mismatch-error-state");

    const dbAfter = recordDbSnapshot(rec, state, "after");
    check(
      rec,
      "db: both rejected uploads leave documents and seed counts unchanged",
      sameDocuments(dbBefore, dbAfter) &&
        !dbAfter.documents.some(
          (doc) => doc.originalName === invalidName || doc.originalName === mismatchName,
        ),
      { before: dbBefore.counts, after: dbAfter.counts },
    );
    const apiOrgAAfter = await getJson(state.baseUrl, `/api/orgs/${SEEDED.orgA.id}/documents`);
    check(
      rec,
      "api: Organisation A list is identical before and after rejected uploads",
      apiOrgAAfter.status === 200 &&
        JSON.stringify(apiOrgAAfter.body?.documents ?? []) ===
          JSON.stringify(apiOrgABefore.body?.documents ?? []),
      documentNamesFromApi(apiOrgAAfter),
    );
    writeEvidenceJson(
      rec,
      "http/upload-failure-after-list.json",
      jsonHttpSummary("GET", `/api/orgs/${SEEDED.orgA.id}/documents`, apiOrgAAfter),
    );
  } finally {
    await closeSession(session, rec);
  }

  rec.data = {
    invalidExe: {
      status: 400,
      error: "Unsupported file type. Allowed types are PDF, TXT, PNG and JPEG.",
    },
    mimeMismatch: { status: 400, error: "File extension does not match the declared file type." },
  };
}

const FLOW_BY_FEATURE = {
  "org-switch": driveOrgSwitch,
  "uploader-upload": driveUploaderUpload,
  "viewer-readonly": driveViewerReadonly,
  "safe-download": driveSafeDownload,
  "upload-failure": driveUploadFailure,
};

async function runFeature(feature, { state, fixtures }) {
  const rec = createRecorder(state, feature);
  let fixtureResult;
  try {
    fixtureResult = await FLOW_BY_FEATURE[feature]({ state, rec, fixtures });
    rec.status = "passed";
  } catch (error) {
    rec.status = "failed";
    rec.error = {
      message: String(error?.message ?? error),
      stack: String(error?.stack ?? ""),
    };
    await captureFailure(rec.activePage, rec);
  } finally {
    rec.activePage = null;
    rec.finishedAt = new Date().toISOString();
  }
  const result = {
    runId: rec.runId,
    feature: rec.feature,
    featureTitle: rec.featureTitle,
    featureFile: FEATURES[rec.feature]?.file ?? null,
    status: rec.status,
    startedAt: rec.startedAt,
    finishedAt: rec.finishedAt,
    baseUrlAtStart: rec.baseUrlAtStart,
    commit: rec.commit,
    steps: rec.steps,
    assertions: rec.assertions,
    network: rec.network,
    data: rec.data,
    artifacts: rec.artifacts,
    error: rec.error ?? null,
  };
  const resultRelativePath = `drive-${feature}.json`;
  writeJsonFile(path.join(rec.evidenceDir, resultRelativePath), result);
  return { result, fixtureResult, resultRelativePath };
}

export async function driveRun({ runId, feature }) {
  validateFeatureSelection(feature);
  const state = loadState(runId);
  if (!state.ready) {
    throw new Error(`Run '${runId}' is not marked ready. Run doctor before driving.`);
  }
  const initialState = { pid: state.pid, port: state.port, baseUrl: state.baseUrl };
  const fixtures = {};
  const selectedFeatures = feature === "all" ? FEATURE_ORDER : [feature];
  const startedAt = new Date().toISOString();
  const featureSummaries = [];
  let overallOk = true;
  let failure = null;

  for (const featureId of selectedFeatures) {
    const currentState = loadState(runId);
    const { result, fixtureResult, resultRelativePath } = await runFeature(featureId, {
      state: currentState,
      fixtures,
    });
    if (fixtureResult?.uploadedDocument) {
      fixtures.uploaded = fixtureResult.uploadedDocument;
    }
    featureSummaries.push({
      feature: featureId,
      status: result.status,
      resultFile: resultRelativePath,
      assertionsPassed: result.assertions.filter((item) => item.ok).length,
      assertionsFailed: result.assertions.filter((item) => !item.ok).length,
      error: result.error?.message ?? null,
    });
    if (result.status !== "passed") {
      overallOk = false;
      failure = { feature: featureId, error: result.error?.message ?? "Unknown failure" };
      break;
    }
  }

  const finalState = loadState(runId);
  const summary = {
    runId,
    requestedFeature: feature,
    status: overallOk ? "passed" : "failed",
    startedAt,
    finishedAt: new Date().toISOString(),
    evidenceDir: runPaths(runId).relative.evidenceDir,
    commit: finalState.commit,
    initialServer: initialState,
    finalServer: {
      pid: finalState.pid,
      port: finalState.port,
      baseUrl: finalState.baseUrl,
      restarts: finalState.restarts.length,
    },
    features: featureSummaries,
    failure,
  };
  if (feature === "all") {
    writeJsonFile(path.join(finalState.evidenceDir, "drive-all.json"), summary);
  }
  return summary;
}

export function validateFeatureSelection(feature) {
  if (feature === "all") {
    return;
  }
  if (!Object.hasOwn(FEATURES, feature)) {
    throw new Error(`Unknown feature '${feature}'. Use one of: ${FEATURE_ORDER.join(", ")}, all.`);
  }
}

export function listFeaturesHelp() {
  return FEATURE_ORDER.map((id) => ({
    id,
    title: FEATURES[id].title,
    featureFile: FEATURES[id].file,
  }));
}
