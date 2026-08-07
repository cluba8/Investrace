import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import BetterSqlite3 from "better-sqlite3";
import { eq } from "drizzle-orm";
import * as schema from "../db/schema";
import {
  DatabaseManager,
  UserDatabaseCapacityError,
  UserDatabaseMigrationRequiredError,
} from "./database-manager";

const directories: string[] = [];
const managers: DatabaseManager[] = [];

afterEach(() => {
  for (const manager of managers.splice(0)) manager.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function testManager(options: { maxOpenDatabases?: number; idleMs?: number; now?: () => Date } = {}) {
  const directory = mkdtempSync(join(tmpdir(), "investrace-database-manager-"));
  directories.push(directory);
  const manager = new DatabaseManager({
    controlDatabasePath: join(directory, "control.sqlite"),
    userDatabaseRoot: join(directory, "users"),
    ...options,
  });
  managers.push(manager);
  return manager;
}

describe("DatabaseManager", () => {
  it("provisions a distinct opaque SQLite database for every subject", () => {
    const manager = testManager();
    const first = manager.acquire("usr_first");
    const second = manager.acquire("usr_second");

    expect(first.databaseId).not.toBe(second.databaseId);
    expect(first.filename).not.toBe(second.filename);
    expect(first.filename).not.toContain("usr_first");
    expect(second.filename).not.toContain("usr_second");
    expect(manager.resolveUser("usr_first")).toMatchObject({
      subjectId: "usr_first",
      databaseId: first.databaseId,
      status: "active",
    });
    expect(statSync(manager.controlDatabasePath).mode & 0o777).toBe(0o600);
    expect(statSync(manager.userDatabaseRoot).mode & 0o777).toBe(0o700);
    expect(statSync(first.filename).mode & 0o777).toBe(0o600);
    expect(statSync(join(manager.userDatabaseRoot,first.databaseId)).mode & 0o777).toBe(0o700);

    first.release();
    second.release();
  });

  it("keeps business rows physically isolated even when a query omits user_id", () => {
    const manager = testManager();
    const first = manager.acquire("usr_first");
    const second = manager.acquire("usr_second");
    const now = new Date().toISOString();

    first.db.insert(schema.portfolioSnapshots).values({
      id: "first-snapshot",
      userId: "usr_first",
      totalValue: 1,
      cashValue: 1,
      currency: "USD",
      source: "test",
      createdAt: now,
    }).run();
    second.db.insert(schema.portfolioSnapshots).values({
      id: "second-snapshot",
      userId: "usr_second",
      totalValue: 2,
      cashValue: 2,
      currency: "USD",
      source: "test",
      createdAt: now,
    }).run();

    expect(first.db.select().from(schema.portfolioSnapshots).all().map((row) => row.id)).toEqual(["first-snapshot"]);
    expect(second.db.select().from(schema.portfolioSnapshots).all().map((row) => row.id)).toEqual(["second-snapshot"]);
    expect(first.db.select().from(schema.portfolioSnapshots).where(eq(schema.portfolioSnapshots.userId, "usr_second")).all()).toEqual([]);

    first.release();
    second.release();
  });

  it("never evicts an active lease and enforces the connection limit", () => {
    const manager = testManager({ maxOpenDatabases: 1 });
    const first = manager.acquire("usr_first");
    expect(() => manager.acquire("usr_second")).toThrow(UserDatabaseCapacityError);
    expect(manager.stats()).toEqual({ openDatabases: 1, activeLeases: 1, maxOpenDatabases: 1 });

    first.release();
    const second = manager.acquire("usr_second");
    expect(manager.stats().openDatabases).toBe(1);
    second.release();
  });

  it("closes idle connections without closing a referenced database", () => {
    let now = new Date("2026-08-07T00:00:00.000Z");
    const manager = testManager({ idleMs: 1_000, now: () => now });
    const lease = manager.acquire("usr_first");
    now = new Date("2026-08-07T00:00:02.000Z");
    expect(manager.sweepIdle()).toBe(0);
    lease.release();
    now = new Date("2026-08-07T00:00:04.000Z");
    expect(manager.sweepIdle()).toBe(1);
    expect(manager.stats().openDatabases).toBe(0);
  });

  it("never runs business schema migrations while serving a request",()=>{
    const directory=mkdtempSync(join(tmpdir(),"investrace-database-schema-"));directories.push(directory);
    const options={controlDatabasePath:join(directory,"control.sqlite"),userDatabaseRoot:join(directory,"users")};
    const firstManager=new DatabaseManager(options);managers.push(firstManager);
    const lease=firstManager.acquire("usr_first");const filename=lease.filename;lease.release();firstManager.close();
    const sqlite=new BetterSqlite3(filename);sqlite.prepare("DELETE FROM __drizzle_migrations WHERE created_at = (SELECT MAX(created_at) FROM __drizzle_migrations)").run();const versionBefore=Number(sqlite.prepare("SELECT MAX(created_at) FROM __drizzle_migrations").pluck().get());sqlite.close();
    const secondManager=new DatabaseManager(options);managers.push(secondManager);
    expect(()=>secondManager.acquire("usr_first")).toThrow(UserDatabaseMigrationRequiredError);
    const verification=new BetterSqlite3(filename,{readonly:true});expect(Number(verification.prepare("SELECT MAX(created_at) FROM __drizzle_migrations").pluck().get())).toBe(versionBefore);verification.close();
  });

  it("refuses a business database whose physical owner marker was changed",()=>{
    const directory=mkdtempSync(join(tmpdir(),"investrace-database-owner-"));directories.push(directory);
    const options={controlDatabasePath:join(directory,"control.sqlite"),userDatabaseRoot:join(directory,"users")};
    const firstManager=new DatabaseManager(options);managers.push(firstManager);const lease=firstManager.acquire("usr_first");const filename=lease.filename;lease.release();firstManager.close();
    const sqlite=new BetterSqlite3(filename);sqlite.prepare("UPDATE investrace_database_owner SET subject_id = ?").run("usr_other");sqlite.close();
    const secondManager=new DatabaseManager(options);managers.push(secondManager);expect(()=>secondManager.acquire("usr_first")).toThrow(/owner does not match/);expect(secondManager.stats().openDatabases).toBe(0);
  });

  it("visits active user databases with bounded concurrency and releases every lease", async () => {
    const manager = testManager({ maxOpenDatabases: 4 });
    for (const subject of ["usr_1", "usr_2", "usr_3", "usr_4", "usr_5"]) manager.acquire(subject).release();
    let active = 0;
    let maximum = 0;
    const visited: string[] = [];
    const processed = await manager.forEachActiveUser(async (_lease, user) => {
      active += 1;
      maximum = Math.max(maximum, active);
      visited.push(user.subjectId);
      await new Promise((resolve) => setTimeout(resolve, 2));
      active -= 1;
    }, { concurrency: 2, pageSize: 3 });

    expect(processed).toBe(5);
    expect(maximum).toBe(2);
    expect(visited.sort()).toEqual(["usr_1", "usr_2", "usr_3", "usr_4", "usr_5"]);
    expect(manager.stats().activeLeases).toBe(0);
  });

  it("rejects invalid subjects before creating a mapping", () => {
    const manager = testManager();
    expect(() => manager.acquire("bad\nsubject")).toThrow(/subjectId/);
    expect(manager.listUsers()).toEqual([]);
  });

  it("atomically binds an approved Agent token to the approving subject and database", () => {
    const manager = testManager();
    const createdAt = "2026-08-07T00:00:00.000Z";
    manager.createPairing({
      id: "pairing-1",
      deviceCodeHash: "device-hash",
      userCode: "ABCD-2345",
      clientId: "codex-test",
      label: "Codex Test",
      requestedScopesJson: JSON.stringify(["journal:full_access"]),
      expiresAt: "2026-08-07T00:10:00.000Z",
      createdAt,
    });

    expect(manager.approvePairing("pairing-1", "usr_first", "2026-08-07T00:01:00.000Z")).toBe(true);
    expect(manager.approvePairing("pairing-1", "usr_second", "2026-08-07T00:02:00.000Z")).toBe(false);
    const consumed = manager.consumePairing({
      pairingId: "pairing-1",
      tokenId: "token-1",
      tokenHash: "token-hash",
      createdAt: "2026-08-07T00:03:00.000Z",
    });

    expect(consumed.token).toMatchObject({
      subjectId: "usr_first",
      databaseId: manager.resolveUser("usr_first")!.databaseId,
      clientId: "codex-test",
    });
    expect(manager.listAgentAccessTokens("usr_first")).toHaveLength(1);
    expect(manager.listAgentAccessTokens("usr_second")).toEqual([]);
    expect(() => manager.consumePairing({ pairingId: "pairing-1", tokenId: "token-2", tokenHash: "other-hash", createdAt })).toThrow(/not approved/);
  });
});
