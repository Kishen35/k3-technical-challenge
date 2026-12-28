import { createApp } from "./app.js";
import type { SqliteDatabase } from "./db.js";

const port = Number.parseInt(process.env.PORT ?? "3001", 10);
const app = createApp();
const db = app.locals.db as SqliteDatabase;
const server = app.listen(port, "127.0.0.1", () => {
  console.log(`Server listening on http://127.0.0.1:${port}`);
});

let shuttingDown = false;
function shutdown(): void {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  server.close(() => {
    db.close();
    process.exit(0);
  });
  server.closeAllConnections();
}

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
