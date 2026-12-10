import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StateStore } from "../../src/aim/StateStore.js";
let root: string;
const stores: StateStore[] = [];
const open = (path: string, now?: () => number) => {
  const db = new StateStore(path, now);
  stores.push(db);
  return db;
};
afterEach(() => {
  for (const s of stores.splice(0)) s.close();
  if (root) rmSync(root, { recursive: true, force: true });
});
const file = () => {
  root = mkdtempSync(join(tmpdir(), "aim-test-"));
  return join(root, "state.sqlite");
};
describe("AIM durable state", () => {
  it("locks automatic and manual runs and fences an expired worker", () => {
    const path = file();
    let now = 1000;
    const a = open(path, () => now),
      b = open(path, () => now);
    const token = a.acquireLease(1000)!;
    expect(b.acquireLease()).toBeNull();
    now = 2001;
    const next = b.acquireLease()!;
    expect(next).not.toBe(token);
    expect(() => a.createCase(token)).toThrow("lease lost");
    a.releaseLease(token);
    expect(a.acquireLease()).toBeNull();
    b.releaseLease(next);
    expect(a.acquireLease()).not.toBeNull();
  });
  it("persists identities and ambiguous operations across database reopening", () => {
    const path = file();
    const a = open(path);
    const token = a.acquireLease()!;
    const id = a.createCase(token);
    a.assignMessage(token, "account/inbox/uidvalidity/123", id);
    expect(a.beginOperation(token, "request-1", id, "mail", "hash")).toBe(true);
    a.releaseLease(token);
    a.close();
    stores.splice(stores.indexOf(a), 1);
    const b = open(path);
    const next = b.acquireLease()!;
    expect(b.caseForMessage("account/inbox/uidvalidity/123")).toBe(id);
    expect(b.operationState("request-1")).toBe("started");
    expect(b.beginOperation(next, "request-1", id, "mail", "hash")).toBe(false);
    expect(() =>
      b.beginOperation(next, "request-1", id, "mail", "different"),
    ).toThrow("conflict");
  });
  it("never reassigns a message to another case or repeats a completed operation", () => {
    const db = open(file()),
      token = db.acquireLease()!;
    const a = db.createCase(token),
      b = db.createCase(token);
    db.assignMessage(token, "source", a);
    db.assignMessage(token, "source", a);
    expect(() => db.assignMessage(token, "source", b)).toThrow("another case");
    db.beginOperation(token, "panel-version", a, "panel", "hash");
    db.finishOperation(token, "panel-version", "succeeded");
    expect(db.beginOperation(token, "panel-version", a, "panel", "hash")).toBe(
      false,
    );
    expect(() => db.finishOperation(token, "panel-version", "unknown")).toThrow(
      "finalized",
    );
  });
  it("activation is durable and never silently advanced by another run", () => {
    const db = open(file()),
      token = db.acquireLease()!;
    const first = db.activate(token, "2026-12-10T00:00:00Z");
    expect(db.activate(token, "2026-12-11T00:00:00Z")).toBe(first);
    db.renewLease(token);
    expect(db.acquireLease()).toBeNull();
  });
});
