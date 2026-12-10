import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { mkdirSync, chmodSync } from "node:fs";
import { dirname, isAbsolute } from "node:path";

/** AIM worker only (Node >=22.13); do not import into the existing MCP startup. */
export class StateStore {
  private readonly db: DatabaseSync;
  constructor(
    path: string,
    private readonly now: () => number = Date.now,
  ) {
    if (!isAbsolute(path))
      throw new Error(
        "AIM state must use an absolute persistent database path",
      );
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(path);
    chmodSync(path, 0o600);
    this.db.exec(`
      PRAGMA journal_mode=WAL;
      PRAGMA synchronous=FULL;
      PRAGMA busy_timeout=5000;
      PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS aim_lease (id INTEGER PRIMARY KEY CHECK(id=1), token TEXT NOT NULL, expires INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS aim_cases (external_id TEXT PRIMARY KEY, created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS aim_messages (source_key TEXT PRIMARY KEY, external_id TEXT NOT NULL REFERENCES aim_cases(external_id));
      CREATE TABLE IF NOT EXISTS aim_operations (
        operation_key TEXT PRIMARY KEY, external_id TEXT NOT NULL REFERENCES aim_cases(external_id),
        kind TEXT NOT NULL CHECK(kind IN ('panel','attachment','mail')), payload_hash TEXT NOT NULL,
        state TEXT NOT NULL CHECK(state IN ('started','succeeded','failed','unknown')), updated_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS aim_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    `);
  }
  close(): void {
    this.db.close();
  }
  private transaction<T>(work: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = work();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
  acquireLease(ttlMs = 60000): string | null {
    if (!Number.isSafeInteger(ttlMs) || ttlMs < 1000)
      throw new Error("Invalid lease duration");
    return this.transaction(() => {
      const row = this.db
        .prepare("SELECT expires FROM aim_lease WHERE id=1")
        .get();
      if (row && Number(row.expires) > this.now()) return null;
      const token = randomUUID();
      this.db
        .prepare(
          "INSERT INTO aim_lease VALUES(1,?,?) ON CONFLICT(id) DO UPDATE SET token=excluded.token,expires=excluded.expires",
        )
        .run(token, this.now() + ttlMs);
      return token;
    });
  }
  private checkLease(token: string): void {
    if (
      !this.db
        .prepare("SELECT 1 FROM aim_lease WHERE id=1 AND token=? AND expires>?")
        .get(token, this.now())
    )
      throw new Error("AIM lease lost; stop processing");
  }
  renewLease(token: string, ttlMs = 60000): void {
    if (!Number.isSafeInteger(ttlMs) || ttlMs < 1000)
      throw new Error("Invalid lease duration");
    this.transaction(() => {
      this.checkLease(token);
      this.db
        .prepare("UPDATE aim_lease SET expires=? WHERE id=1")
        .run(this.now() + ttlMs);
    });
  }
  releaseLease(token: string): void {
    this.db.prepare("DELETE FROM aim_lease WHERE id=1 AND token=?").run(token);
  }
  createCase(token: string): string {
    return this.transaction(() => {
      this.checkLease(token);
      const id = `aim-${randomUUID()}`;
      this.db.prepare("INSERT INTO aim_cases VALUES(?,?)").run(id, this.now());
      return id;
    });
  }
  assignMessage(token: string, sourceKey: string, externalId: string): void {
    this.transaction(() => {
      this.checkLease(token);
      const existing = this.db
        .prepare("SELECT external_id FROM aim_messages WHERE source_key=?")
        .get(sourceKey);
      if (existing && existing.external_id !== externalId)
        throw new Error(
          "Message already belongs to another case; manual resolution required",
        );
      this.db
        .prepare("INSERT OR IGNORE INTO aim_messages VALUES(?,?)")
        .run(sourceKey, externalId);
    });
  }
  caseForMessage(sourceKey: string): string | undefined {
    return this.db
      .prepare("SELECT external_id FROM aim_messages WHERE source_key=?")
      .get(sourceKey)?.external_id as string | undefined;
  }
  beginOperation(
    token: string,
    key: string,
    externalId: string,
    kind: "panel" | "attachment" | "mail",
    hash: string,
  ): boolean {
    return this.transaction(() => {
      this.checkLease(token);
      const existing = this.db
        .prepare(
          "SELECT external_id,kind,payload_hash FROM aim_operations WHERE operation_key=?",
        )
        .get(key);
      if (existing) {
        if (
          existing.external_id !== externalId ||
          existing.kind !== kind ||
          existing.payload_hash !== hash
        )
          throw new Error("Operation key conflict");
        return false; // Includes started/unknown: never repeat an ambiguous external effect.
      }
      this.db
        .prepare("INSERT INTO aim_operations VALUES(?,?,?,?,'started',?)")
        .run(key, externalId, kind, hash, this.now());
      return true;
    });
  }
  finishOperation(
    token: string,
    key: string,
    state: "succeeded" | "failed" | "unknown",
  ): void {
    this.transaction(() => {
      this.checkLease(token);
      const result = this.db
        .prepare(
          "UPDATE aim_operations SET state=?,updated_at=? WHERE operation_key=? AND state='started'",
        )
        .run(state, this.now(), key);
      if (!result.changes)
        throw new Error("Operation missing or already finalized");
    });
  }
  operationState(key: string): string | undefined {
    return this.db
      .prepare("SELECT state FROM aim_operations WHERE operation_key=?")
      .get(key)?.state as string | undefined;
  }
  activate(token: string, at: string): string {
    if (!Number.isFinite(Date.parse(at)))
      throw new Error("Invalid activation date");
    return this.transaction(() => {
      this.checkLease(token);
      this.db
        .prepare("INSERT OR IGNORE INTO aim_settings VALUES('activatedAt',?)")
        .run(new Date(at).toISOString());
      return this.db
        .prepare("SELECT value FROM aim_settings WHERE key='activatedAt'")
        .get()!.value as string;
    });
  }
}
