import fs from "node:fs";
import path from "node:path";
import express from "express";

const port = Number.parseInt(process.env.PORT ?? "3001", 10);
const app = express();
app.disable("x-powered-by");

app.get("/api/health", (_req, res) => {
  res.json({ status: "ok" });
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

app.listen(port, "127.0.0.1", () => {
  console.log(`Server listening on http://127.0.0.1:${port}`);
});
