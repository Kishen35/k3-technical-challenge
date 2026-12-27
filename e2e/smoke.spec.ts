import { expect, test } from "@playwright/test";

test("the production application renders and serves a healthy API", async ({ page, request }) => {
  const healthResponse = await request.get("/api/health");
  expect(healthResponse.ok()).toBe(true);
  expect(await healthResponse.json()).toEqual({ status: "ok" });

  await page.goto("/");
  await expect(page.getByRole("heading", { name: "K3 Client Document Portal" })).toBeVisible();
});
