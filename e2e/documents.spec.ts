import { type APIRequestContext, type Page, expect, test } from "@playwright/test";

interface Organisation {
  id: string;
  name: string;
  role: string;
}

interface MeResponse {
  id: string;
  name: string;
  organisations: Organisation[];
}

interface DocumentMetadata {
  id: string;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  uploadedBy: string;
  createdAt: string;
}

async function getMe(request: APIRequestContext): Promise<MeResponse> {
  const response = await request.get("/api/me");
  expect(response.ok(), `GET /api/me failed with ${response.status()}`).toBe(true);
  return (await response.json()) as MeResponse;
}

async function getDocuments(
  request: APIRequestContext,
  orgId: string,
): Promise<DocumentMetadata[]> {
  const response = await request.get(`/api/orgs/${orgId}/documents`);
  expect(response.ok(), `GET /api/orgs/${orgId}/documents failed with ${response.status()}`).toBe(
    true,
  );
  const body = (await response.json()) as { documents: DocumentMetadata[] };
  return body.documents;
}

function requireOrg(me: MeResponse, orgId: string, expectedRole: string): Organisation {
  const org = me.organisations.find((candidate) => candidate.id === orgId);
  expect(org, `Expected /api/me to include organisation ${orgId}`).toBeTruthy();
  expect(org?.role).toBe(expectedRole);
  if (!org) {
    throw new Error(`Missing organisation ${orgId}`);
  }
  return org;
}

async function expectDocumentsSettled(page: Page): Promise<void> {
  await expect(
    page
      .getByTestId("document-list")
      .or(page.getByTestId("documents-empty"))
      .or(page.getByTestId("documents-error")),
  ).toBeVisible();
}

test("organisation switching isolates document lists and shows the Organisation B sample", async ({
  page,
  request,
}) => {
  const me = await getMe(request);
  const orgA = requireOrg(me, "org-a", "uploader");
  const orgB = requireOrg(me, "org-b", "viewer");
  const orgBDocuments = await getDocuments(request, "org-b");
  const sampleDocument = orgBDocuments[0];
  expect(sampleDocument, "Organisation B should have a seeded sample document").toBeTruthy();
  if (!sampleDocument) {
    return;
  }

  await page.goto("/");
  await expect(page.getByTestId("current-organisation")).toHaveText(orgA.name);
  await expect(page.getByTestId("current-role")).toHaveText("Role: Uploader");
  await expectDocumentsSettled(page);
  await expect(
    page.getByTestId("document-list").getByText(sampleDocument.originalName),
  ).toHaveCount(0);

  await page.getByTestId("org-switch-org-b").click();
  await expect(page.getByTestId("current-organisation")).toHaveText(orgB.name);
  await expect(page.getByTestId("current-role")).toHaveText("Role: Viewer");
  for (const document of orgBDocuments) {
    await expect(page.getByTestId(`document-row-${document.id}`)).toBeVisible();
  }
  await expect(page.getByTestId(`document-download-${sampleDocument.id}`)).toHaveAttribute(
    "href",
    `/api/orgs/org-b/documents/${sampleDocument.id}`,
  );

  await page.getByTestId("org-switch-org-a").click();
  await expect(page.getByTestId("current-organisation")).toHaveText(orgA.name);
  await expectDocumentsSettled(page);
  await expect(
    page.getByTestId("document-list").getByText(sampleDocument.originalName),
  ).toHaveCount(0);
});

test("upload controls follow role while the server rejects viewer uploads", async ({
  page,
  request,
}) => {
  const me = await getMe(request);
  const orgA = requireOrg(me, "org-a", "uploader");
  const orgB = requireOrg(me, "org-b", "viewer");

  await page.goto("/");
  await expect(page.getByTestId("current-organisation")).toHaveText(orgA.name);
  await expect(page.getByTestId("upload-form")).toBeVisible();
  await expect(page.getByTestId("document-file-input")).toBeVisible();
  await expect(page.getByTestId("upload-button")).toBeVisible();
  await expect(page.getByTestId("viewer-notice")).toHaveCount(0);

  await page.getByTestId("org-switch-org-b").click();
  await expect(page.getByTestId("current-organisation")).toHaveText(orgB.name);
  await expect(page.getByTestId("current-role")).toHaveText("Role: Viewer");
  await expect(page.getByTestId("viewer-notice")).toBeVisible();
  await expect(page.getByTestId("viewer-notice")).toContainText("Viewer");
  await expect(page.getByTestId("viewer-notice")).toContainText(orgB.name);
  await expect(page.getByTestId("upload-form")).toHaveCount(0);
  await expect(page.getByTestId("upload-button")).toHaveCount(0);
  await expect(page.getByTestId("document-file-input")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Upload document" })).toHaveCount(0);

  // Hiding the upload control is only a UX affordance: the real HTTP API must reject viewers.
  const rejectedUpload = await request.post("/api/orgs/org-b/documents", {
    multipart: {
      file: {
        name: `viewer-blocked-${Date.now()}.txt`,
        mimeType: "text/plain",
        buffer: Buffer.from("Synthetic viewer upload attempt."),
      },
    },
  });
  expect(rejectedUpload.status()).toBe(403);
  const rejectedBody = (await rejectedUpload.json()) as { error?: unknown };
  expect(typeof rejectedBody.error).toBe("string");
  expect((rejectedBody.error as string).trim().length).toBeGreaterThan(0);
});

test("uploader uploads in Organisation A, sees success, and keeps the list isolated", async ({
  page,
  request,
}) => {
  const me = await getMe(request);
  const orgA = requireOrg(me, "org-a", "uploader");
  const orgB = requireOrg(me, "org-b", "viewer");
  const orgBDocuments = await getDocuments(request, "org-b");
  const sampleDocument = orgBDocuments[0];
  expect(sampleDocument, "Organisation B should have a seeded sample document").toBeTruthy();
  if (!sampleDocument) {
    return;
  }

  const uniqueName = `e2e-upload-${Date.now()}.txt`;
  const content = `Synthetic E2E upload ${uniqueName}\n`;

  await page.goto("/");
  await expect(page.getByTestId("current-organisation")).toHaveText(orgA.name);
  await expect(page.getByTestId("current-role")).toHaveText("Role: Uploader");
  await expectDocumentsSettled(page);

  await page.getByTestId("document-file-input").setInputFiles({
    name: uniqueName,
    mimeType: "text/plain",
    buffer: Buffer.from(content, "utf-8"),
  });

  const [uploadResponse] = await Promise.all([
    page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === "/api/orgs/org-a/documents",
    ),
    page.getByTestId("upload-button").click(),
  ]);
  expect(uploadResponse.status()).toBe(201);
  const uploadBody = (await uploadResponse.json()) as { document: DocumentMetadata };
  expect(uploadBody.document.originalName).toBe(uniqueName);

  const status = page.getByTestId("upload-status");
  await expect(status).toHaveAttribute("data-status", "success");
  await expect(status).toContainText(uniqueName);
  await expect(page.getByTestId("current-organisation")).toHaveText(orgA.name);
  await expect(page.getByTestId(`document-row-${uploadBody.document.id}`)).toBeVisible();
  await expect(page.getByTestId(`document-download-${uploadBody.document.id}`)).toHaveAttribute(
    "href",
    `/api/orgs/org-a/documents/${uploadBody.document.id}`,
  );

  const downloadResponse = await request.get(`/api/orgs/org-a/documents/${uploadBody.document.id}`);
  expect(downloadResponse.ok()).toBe(true);
  expect(await downloadResponse.text()).toBe(content);

  await page.getByTestId("org-switch-org-b").click();
  await expect(page.getByTestId("current-organisation")).toHaveText(orgB.name);
  await expect(page.getByTestId(`document-row-${sampleDocument.id}`)).toBeVisible();
  await expect(page.getByTestId("document-list").getByText(uniqueName)).toHaveCount(0);
  const crossOrgRead = await request.get(`/api/orgs/org-b/documents/${uploadBody.document.id}`);
  expect(crossOrgRead.status()).toBe(404);

  await page.getByTestId("org-switch-org-a").click();
  await expect(page.getByTestId("current-organisation")).toHaveText(orgA.name);
  await expect(page.getByTestId(`document-row-${uploadBody.document.id}`)).toBeVisible();
  await expect(page.getByTestId(`document-row-${sampleDocument.id}`)).toHaveCount(0);
});

test("invalid upload in Organisation A shows the server error state", async ({ page, request }) => {
  const me = await getMe(request);
  const orgA = requireOrg(me, "org-a", "uploader");
  const invalidName = `e2e-invalid-${Date.now()}.exe`;

  await page.goto("/");
  await expect(page.getByTestId("current-organisation")).toHaveText(orgA.name);
  await expect(page.getByTestId("upload-button")).toBeVisible();
  await expectDocumentsSettled(page);

  await page.getByTestId("document-file-input").setInputFiles({
    name: invalidName,
    mimeType: "application/octet-stream",
    buffer: Buffer.from("Synthetic disallowed upload."),
  });

  const [failedResponse] = await Promise.all([
    page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === "/api/orgs/org-a/documents",
    ),
    page.getByTestId("upload-button").click(),
  ]);
  expect(failedResponse.status()).toBeGreaterThanOrEqual(400);
  expect(failedResponse.status()).toBeLessThan(500);
  const errorBody = (await failedResponse.json()) as { error?: unknown };
  expect(typeof errorBody.error).toBe("string");
  const serverError = errorBody.error as string;
  expect(serverError.trim().length).toBeGreaterThan(0);

  const status = page.getByTestId("upload-status");
  await expect(status).toHaveAttribute("data-status", "error");
  await expect(status).toHaveAttribute("role", "alert");
  await expect(status).toContainText("Upload failed");
  await expect(status).toContainText(serverError);
  await expect(page.getByTestId("current-organisation")).toHaveText(orgA.name);
  await expect(page.getByTestId("current-role")).toHaveText("Role: Uploader");
  await expect(page.getByTestId("upload-button")).toBeEnabled();
  await expect(page.getByTestId("document-list").getByText(invalidName)).toHaveCount(0);
});
