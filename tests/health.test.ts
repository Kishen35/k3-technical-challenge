import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../server/app.js";

describe("application smoke test", () => {
  it("reports a healthy API", async () => {
    const response = await request(createApp()).get("/api/health").expect(200);

    expect(response.body).toEqual({ status: "ok" });
  });
});
