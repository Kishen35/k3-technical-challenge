import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";

export type SqliteDatabase = Database.Database;
export type OrgRole = "uploader" | "viewer";

export const SEEDED_USER_ID = "user-1";
export const SEEDED_USER_NAME = "Alex Morgan";
export const ORG_A_ID = "org-a";
export const ORG_A_NAME = "Organisation A";
export const ORG_B_ID = "org-b";
export const ORG_B_NAME = "Organisation B";
export const SAMPLE_DOCUMENT_ID = "doc-sample-org-b";
export const SAMPLE_DOCUMENT_NAME = "sample-welcome.txt";
export const SAMPLE_DOCUMENT_MIME_TYPE = "text/plain";
export const SAMPLE_DOCUMENT_CREATED_AT = "2025-01-15T10:00:00.000Z";
export const SAMPLE_DOCUMENT_CONTENT = Buffer.from(
  "Welcome to Organisation B. This is a synthetic sample document.\n",
  "utf8",
);

export function resolveDatabasePath(override?: string): string {
  const configured = override ?? process.env.DATABASE_PATH ?? "./data/app.db";
  return configured === ":memory:" ? configured : path.resolve(configured);
}

export function openDatabase(databasePath?: string): SqliteDatabase {
  const resolvedPath = resolveDatabasePath(databasePath);
  if (resolvedPath !== ":memory:") {
    fs.mkdirSync(path.dirname(resolvedPath), { recursive: true });
  }

  const db = new Database(resolvedPath);
  db.pragma("foreign_keys = ON");
  initializeSchema(db);
  seedDatabase(db);
  return db;
}

function initializeSchema(db: SqliteDatabase): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS organisations (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS memberships (
      user_id TEXT NOT NULL REFERENCES users(id),
      organisation_id TEXT NOT NULL REFERENCES organisations(id),
      role TEXT NOT NULL CHECK (role IN ('uploader', 'viewer')),
      PRIMARY KEY (user_id, organisation_id)
    );

    CREATE TABLE IF NOT EXISTS documents (
      id TEXT PRIMARY KEY,
      organisation_id TEXT NOT NULL REFERENCES organisations(id),
      original_name TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      size_bytes INTEGER NOT NULL CHECK (size_bytes >= 0),
      content BLOB NOT NULL,
      uploaded_by TEXT NOT NULL REFERENCES users(id),
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_documents_organisation_created
      ON documents (organisation_id, created_at);
  `);
}

function seedDatabase(db: SqliteDatabase): void {
  const seed = db.transaction(() => {
    db.prepare("INSERT OR IGNORE INTO users (id, name) VALUES (?, ?)").run(
      SEEDED_USER_ID,
      SEEDED_USER_NAME,
    );
    db.prepare("INSERT OR IGNORE INTO organisations (id, name) VALUES (?, ?)").run(
      ORG_A_ID,
      ORG_A_NAME,
    );
    db.prepare("INSERT OR IGNORE INTO organisations (id, name) VALUES (?, ?)").run(
      ORG_B_ID,
      ORG_B_NAME,
    );

    const insertMembership = db.prepare(
      "INSERT OR IGNORE INTO memberships (user_id, organisation_id, role) VALUES (?, ?, ?)",
    );
    insertMembership.run(SEEDED_USER_ID, ORG_A_ID, "uploader");
    insertMembership.run(SEEDED_USER_ID, ORG_B_ID, "viewer");

    db.prepare(
      `INSERT OR IGNORE INTO documents
        (id, organisation_id, original_name, mime_type, size_bytes, content, uploaded_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      SAMPLE_DOCUMENT_ID,
      ORG_B_ID,
      SAMPLE_DOCUMENT_NAME,
      SAMPLE_DOCUMENT_MIME_TYPE,
      SAMPLE_DOCUMENT_CONTENT.length,
      SAMPLE_DOCUMENT_CONTENT,
      SEEDED_USER_ID,
      SAMPLE_DOCUMENT_CREATED_AT,
    );
  });

  seed();
}
