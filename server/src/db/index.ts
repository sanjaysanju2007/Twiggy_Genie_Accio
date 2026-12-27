import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { getEnv } from "../config/env.js";
import { initSchema } from "./schema.js";

export type AppDatabase = DatabaseSync;

let singletonDb: AppDatabase | null = null;

/**
 * Executes a synchronous callback inside an ACID SQLite transaction
 * (BEGIN IMMEDIATE ... COMMIT, with ROLLBACK on error).
 */
export function runInTransaction<T>(db: AppDatabase, fn: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (err) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // Ignore rollback errors if transaction is already closed.
    }
    throw err;
  }
}

/**
 * Opens a SQLite database at the given path (or ":memory:") using Node's
 * built-in `node:sqlite` driver, enables WAL (for file-backed DBs), foreign
 * key enforcement, and busy timeout, and ensures the schema is initialized.
 */
export function openDatabase(dbPath: string): AppDatabase {
  if (dbPath !== ":memory:") {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }

  const db = new DatabaseSync(dbPath);
  if (dbPath !== ":memory:") {
    db.exec("PRAGMA journal_mode = WAL;");
  }
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec("PRAGMA busy_timeout = 5000;");

  initSchema(db);
  return db;
}

/**
 * Returns the shared application SQLite instance, creating it lazily.
 */
export function getDb(): AppDatabase {
  if (!singletonDb) {
    const env = getEnv();
    singletonDb = openDatabase(env.resolvedDbPath);
  }
  return singletonDb;
}

/**
 * Closes the shared application SQLite instance (for tests & graceful shutdown).
 */
export function closeDb(): void {
  if (singletonDb) {
    singletonDb.close();
    singletonDb = null;
  }
}
