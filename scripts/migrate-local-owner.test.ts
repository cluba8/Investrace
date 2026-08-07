import { afterEach, describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import BetterSqlite3 from "better-sqlite3";
import * as schema from "../db/schema";
import { openDatabase } from "../server/db";
import { migrateLocalOwner } from "./migrate-local-owner";

const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), "investrace-owner-migration-"));
  directories.push(directory);
  const sourcePath = join(directory, "source.sqlite");
  const controlDatabasePath = join(directory, "control", "control.sqlite");
  const userDatabaseRoot = join(directory, "users");
  const source = openDatabase(sourcePath);
  const createdAt = "2026-08-07T00:00:00.000Z";
  source.db.insert(schema.portfolioSnapshots).values({
    id: "snapshot-1", userId: "local-owner", totalValue: 123, cashValue: 123,
    currency: "USD", source: "test", createdAt,
  }).run();
  source.db.insert(schema.agentAccessTokens).values({
    id: "legacy-token", userId: "local-owner", clientId: "legacy-agent", label: "Legacy Agent",
    tokenHash: "sensitive-token-hash", scopesJson: JSON.stringify(["journal:full_access"]),
    createdAt, lastUsedAt: null, revokedAt: null,
  }).run();
  source.db.insert(schema.agentPairingSessions).values({
    id: "legacy-pairing", deviceCodeHash: "device-hash", userCode: "ABCD-2345",
    clientId: "legacy-agent", label: "Legacy Agent", requestedScopesJson: "[]", status: "pending",
    expiresAt: "2026-08-07T00:10:00.000Z", approvedAt: null, consumedAt: null, createdAt,
  }).run();
  source.sqlite.close();
  return { directory, sourcePath, controlDatabasePath, userDatabaseRoot };
}

describe("local-owner migration", () => {
  it("previews without creating control or user databases", async () => {
    const paths = fixture();
    const before = readFileSync(paths.sourcePath);
    const report = await migrateLocalOwner({ ...paths, targetSubject: "usr_portal" });

    expect(report.mode).toBe("preview");
    expect(report.target.databaseId).toBeNull();
    expect(report.ownerTables.find((item) => item.table === "portfolio_snapshots")).toMatchObject({ localOwnerRows: 1, otherOwnerRows: 0 });
    expect(report.legacyAgentAccessTokenCount).toBe(1);
    expect(report.pendingPairingCount).toBe(1);
    expect(existsSync(paths.controlDatabasePath)).toBe(false);
    expect(readFileSync(paths.sourcePath)).toEqual(before);
  });

  it("publishes a verified user database while leaving the source unchanged and revoking legacy tokens", async () => {
    const paths = fixture();
    const before = readFileSync(paths.sourcePath);
    const databaseId = "123e4567-e89b-42d3-a456-426614174000";
    const report = await migrateLocalOwner({
      ...paths,
      targetSubject: "usr_portal",
      apply: true,
      databaseId,
      now: () => new Date("2026-08-07T01:00:00.000Z"),
    });

    expect(report.target).toMatchObject({ subjectId: "usr_portal", databaseId, integrity: "ok" });
    expect(report.artifactPath).not.toBeNull();
    expect(readFileSync(paths.sourcePath)).toEqual(before);
    expect(statSync(paths.controlDatabasePath).mode & 0o777).toBe(0o600);
    expect(statSync(paths.userDatabaseRoot).mode & 0o777).toBe(0o700);
    expect(statSync(report.target.path!).mode & 0o777).toBe(0o600);

    const migrated = new BetterSqlite3(report.target.path!, { readonly: true });
    expect(migrated.prepare("SELECT user_id FROM portfolio_snapshots").pluck().all()).toEqual(["usr_portal"]);
    expect(migrated.prepare("SELECT COUNT(*) FROM agent_access_tokens").pluck().get()).toBe(0);
    expect(migrated.prepare("SELECT COUNT(*) FROM agent_pairing_sessions").pluck().get()).toBe(0);
    expect(migrated.prepare("SELECT subject_id FROM investrace_database_owner").pluck().get()).toBe("usr_portal");
    migrated.close();

    const control = new BetterSqlite3(paths.controlDatabasePath, { readonly: true });
    expect(control.prepare("SELECT subject_id, database_id, status FROM service_users").get()).toEqual({
      subject_id: "usr_portal", database_id: databaseId, status: "active",
    });
    expect(control.prepare("SELECT subject_id, database_id, revoked_at FROM agent_access_tokens").get()).toEqual({
      subject_id: "usr_portal", database_id: databaseId, revoked_at: "2026-08-07T01:00:00.000Z",
    });
    control.close();

    const artifact = readFileSync(report.artifactPath!, "utf8");
    expect(artifact).not.toContain("sensitive-token-hash");
    expect(artifact).not.toContain("Legacy Agent");
    await expect(migrateLocalOwner({ ...paths, targetSubject: "usr_portal", apply: true })).rejects.toThrow(/already has/);
  });
});
