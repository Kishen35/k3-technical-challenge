import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../server/app.js";
import type { SqliteDatabase } from "../server/db.js";

describe("application smoke test", () => {
  it("reports a healthy API", async () => {
    const app = createApp({ databasePath: ":memory:" });
    const db = app.locals.db as SqliteDatabase;
    try {
      const response = await request(app).get("/api/health").expect(200);

      expect(response.body).toEqual({ status: "ok" });
    } finally {
      db.close();
    }
  });
});
