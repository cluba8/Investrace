import { createHash, randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import BetterSqlite3, { type Database as SqliteDatabase } from "better-sqlite3";
import { controlSchemaStatements, CONTROL_SCHEMA_VERSION } from "../db/control-schema";
import { openDatabase } from "../server/db";

const LOCAL_OWNER = "local-owner";
const SUBJECT_MAX_LENGTH = 512;
const AGENT_CONTROL_TABLES = ["agent_access_tokens", "agent_pairing_sessions"] as const;

export type LocalOwnerMigrationOptions = {
  sourcePath: string;
  controlDatabasePath: string;
  userDatabaseRoot: string;
  targetSubject: string;
  apply?: boolean;
  artifactDirectory?: string;
  now?: () => Date;
  databaseId?: string;
};

type OwnerTableEvidence = {
  table: string;
  localOwnerRows: number;
  otherOwnerRows: number;
  fingerprint: string;
};

export type LocalOwnerMigrationReport = {
  mode: "preview" | "apply";
  source: { path: string; sha256: string; integrity: string };
  target: { subjectId: string; databaseId: string | null; path: string | null; sha256: string | null; integrity: string | null };
  ownerTables: OwnerTableEvidence[];
  legacyAgentAccessTokenCount: number;
  pendingPairingCount: number;
  foreignKeyViolationCount: number;
  artifactPath: string | null;
};

export async function migrateLocalOwner(options: LocalOwnerMigrationOptions): Promise<LocalOwnerMigrationReport> {
  const sourcePath = resolve(options.sourcePath);
  const controlDatabasePath = resolve(options.controlDatabasePath);
  const userDatabaseRoot = resolve(options.userDatabaseRoot);
  const targetSubject = validateSubject(options.targetSubject);
  const now = options.now ?? (() => new Date());
  if (!existsSync(sourcePath)) throw new Error(`Source database does not exist: ${sourcePath}`);
  if (sourcePath === controlDatabasePath) throw new Error("Source and control database paths must differ");

  const source = new BetterSqlite3(sourcePath, { readonly: true, fileMustExist: true });
  let preview: LocalOwnerMigrationReport;
  try {
    const integrity = integrityCheck(source);
    if (integrity !== "ok") throw new Error(`Source database failed integrity_check: ${integrity}`);
    const ownerTables = collectOwnerEvidence(source, LOCAL_OWNER);
    assertMigratableOwners(ownerTables);
    preview = {
      mode: options.apply ? "apply" : "preview",
      source: { path: sourcePath, sha256: sha256File(sourcePath), integrity },
      target: { subjectId: targetSubject, databaseId: null, path: null, sha256: null, integrity: null },
      ownerTables,
      legacyAgentAccessTokenCount: tableCount(source, "agent_access_tokens"),
      pendingPairingCount: tableCount(source, "agent_pairing_sessions"),
      foreignKeyViolationCount: foreignKeyViolationCount(source),
      artifactPath: null,
    };
  } finally {
    source.close();
  }
  if (!options.apply) return preview;
  if (preview.foreignKeyViolationCount !== 0) throw new Error("Source database contains foreign key violations");

  secureDirectory(dirname(controlDatabasePath));
  secureDirectory(userDatabaseRoot);
  const control = new BetterSqlite3(controlDatabasePath);
  chmodSync(controlDatabasePath, 0o600);
  control.pragma("journal_mode = WAL");
  control.pragma("foreign_keys = ON");
  applyControlSchema(control, now().toISOString());
  const existing = control.prepare("SELECT database_id, status FROM service_users WHERE subject_id = ?").get(targetSubject);
  if (existing) {
    control.close();
    throw new Error(`Target subject already has a control database mapping: ${targetSubject}`);
  }

  const databaseId = options.databaseId ?? randomUUID();
  assertDatabaseId(databaseId);
  const finalDirectory = join(userDatabaseRoot, databaseId);
  const finalPath = join(finalDirectory, "investrace.sqlite");
  const temporaryDirectory = join(userDatabaseRoot, `.migrate-${databaseId}.tmp`);
  const temporaryPath = join(temporaryDirectory, "investrace.sqlite");
  if (existsSync(finalDirectory) || existsSync(temporaryDirectory)) {
    control.close();
    throw new Error(`Migration target already exists for database ${databaseId}`);
  }

  let mappingInserted = false;
  try {
    secureDirectory(temporaryDirectory);
    const backupSource = new BetterSqlite3(sourcePath, { readonly: true, fileMustExist: true });
    try {
      await backupSource.backup(temporaryPath);
    } finally {
      backupSource.close();
    }
    const migratedSchema=openDatabase(temporaryPath);
    migratedSchema.sqlite.close();
    chmodSync(temporaryPath, 0o600);
    const target = new BetterSqlite3(temporaryPath);
    let revokedTokens: LegacyAgentToken[] = [];
    try {
      target.pragma("foreign_keys = ON");
      revokedTokens = readLegacyAgentTokens(target);
      target.transaction(() => {
        for (const evidence of preview.ownerTables) {
          target.prepare(`UPDATE ${quoteIdentifier(evidence.table)} SET user_id = ? WHERE user_id = ?`).run(targetSubject, LOCAL_OWNER);
        }
        for (const table of AGENT_CONTROL_TABLES) if (tableExists(target, table)) target.exec(`DELETE FROM ${quoteIdentifier(table)}`);
        target.exec(`CREATE TABLE IF NOT EXISTS investrace_database_owner (subject_id TEXT PRIMARY KEY, created_at TEXT NOT NULL)`);
        target.exec("DELETE FROM investrace_database_owner");
        target.prepare("INSERT INTO investrace_database_owner(subject_id, created_at) VALUES (?, ?)").run(targetSubject, now().toISOString());
      })();
      const postEvidence = collectOwnerEvidence(target, targetSubject);
      verifyEvidence(preview.ownerTables, postEvidence, target);
      const remainingLocalOwnerTables=collectOwnerEvidence(target,LOCAL_OWNER).filter(item=>item.localOwnerRows>0);
      if(remainingLocalOwnerTables.length)throw new Error(`local-owner rows remain in: ${remainingLocalOwnerTables.map(item=>item.table).join(", ")}`);
      if (integrityCheck(target) !== "ok") throw new Error("Migrated database failed integrity_check");
      if (foreignKeyViolationCount(target) !== 0) throw new Error("Migrated database contains foreign key violations");
    } finally {
      target.close();
    }

    const timestamp = now().toISOString();
    control.prepare(
      `INSERT INTO service_users(subject_id, database_id, status, created_at, last_seen_at)
       VALUES (?, ?, 'migrating', ?, ?)`,
    ).run(targetSubject, databaseId, timestamp, timestamp);
    mappingInserted = true;
    renameSync(temporaryDirectory, finalDirectory);
    control.transaction(() => {
      const insertToken = control.prepare(
        `INSERT INTO agent_access_tokens(id, token_hash, subject_id, database_id, client_id, label, scopes_json, created_at, last_used_at, revoked_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const token of revokedTokens) insertToken.run(
        token.id, token.tokenHash, targetSubject, databaseId, token.clientId, token.label,
        token.scopesJson, token.createdAt, token.lastUsedAt, token.revokedAt ?? timestamp,
      );
      control.prepare("UPDATE service_users SET status = 'active', last_seen_at = ? WHERE subject_id = ? AND status = 'migrating'").run(timestamp, targetSubject);
    })();

    const final = new BetterSqlite3(finalPath, { readonly: true, fileMustExist: true });
    const finalIntegrity = integrityCheck(final);
    final.close();
    const artifactDirectory = resolve(options.artifactDirectory ?? join(dirname(controlDatabasePath), "migration-artifacts"));
    secureDirectory(artifactDirectory);
    const artifactPath = join(artifactDirectory, `local-owner-${databaseId}.json`);
    const report: LocalOwnerMigrationReport = {
      ...preview,
      target: { subjectId: targetSubject, databaseId, path: finalPath, sha256: sha256File(finalPath), integrity: finalIntegrity },
      artifactPath,
    };
    writeFileSync(artifactPath, `${JSON.stringify(report, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
    return report;
  } catch (error) {
    if (existsSync(temporaryDirectory)) rmSync(temporaryDirectory, { recursive: true, force: true });
    if (mappingInserted && !existsSync(finalDirectory)) control.prepare("DELETE FROM service_users WHERE subject_id = ? AND status = 'migrating'").run(targetSubject);
    throw error;
  } finally {
    control.close();
  }
}

type LegacyAgentToken = {
  id: string; tokenHash: string; clientId: string; label: string; scopesJson: string;
  createdAt: string; lastUsedAt: string | null; revokedAt: string | null;
};

function readLegacyAgentTokens(db: SqliteDatabase): LegacyAgentToken[] {
  if (!tableExists(db, "agent_access_tokens")) return [];
  return db.prepare(
    `SELECT id, token_hash AS tokenHash, client_id AS clientId, label, scopes_json AS scopesJson,
            created_at AS createdAt, last_used_at AS lastUsedAt, revoked_at AS revokedAt
     FROM agent_access_tokens`,
  ).all() as LegacyAgentToken[];
}

function collectOwnerEvidence(db: SqliteDatabase, owner: string): OwnerTableEvidence[] {
  return ownerTables(db).map((table) => {
    const localOwnerRows = Number(db.prepare(`SELECT COUNT(*) FROM ${quoteIdentifier(table)} WHERE user_id = ?`).pluck().get(owner));
    const otherOwnerRows = Number(db.prepare(`SELECT COUNT(*) FROM ${quoteIdentifier(table)} WHERE user_id <> ?`).pluck().get(owner));
    const tableColumns=db.pragma(`table_info(${quoteIdentifier(table)})`) as Array<{name:string;pk:number}>;
    const primaryKeys = tableColumns.filter((column) => column.pk > 0).sort((left, right) => left.pk - right.pk).map((column) => column.name);
    const evidenceColumns=tableColumns.map(column=>column.name).filter(column=>column!=="user_id");
    const fingerprint = createHash("sha256");
    fingerprint.update(`${table}:${localOwnerRows}:`);
    if (evidenceColumns.length) {
      const columns = evidenceColumns.map(quoteIdentifier).join(", ");
      const order = (primaryKeys.length?primaryKeys:evidenceColumns).map(quoteIdentifier).join(", ");
      const rows = db.prepare(`SELECT ${columns} FROM ${quoteIdentifier(table)} WHERE user_id = ? ORDER BY ${order}`).raw().all(owner);
      for (const row of rows) fingerprint.update(JSON.stringify(row));
    }
    return { table, localOwnerRows, otherOwnerRows, fingerprint: fingerprint.digest("hex") };
  });
}

function verifyEvidence(before: OwnerTableEvidence[], after: OwnerTableEvidence[], target: SqliteDatabase) {
  const byTable = new Map(after.map((item) => [item.table, item]));
  for (const source of before) {
    const migrated = byTable.get(source.table);
    if (!migrated || migrated.localOwnerRows !== source.localOwnerRows || migrated.fingerprint !== source.fingerprint) {
      throw new Error(`Owner row verification failed for ${source.table}`);
    }
    const remaining = Number(target.prepare(`SELECT COUNT(*) FROM ${quoteIdentifier(source.table)} WHERE user_id = ?`).pluck().get(LOCAL_OWNER));
    if (remaining !== 0) throw new Error(`local-owner rows remain in ${source.table}`);
  }
}

function assertMigratableOwners(evidence: OwnerTableEvidence[]) {
  const mixed = evidence.filter((item) => item.otherOwnerRows > 0);
  if (mixed.length) throw new Error(`Source database contains non-local owners in: ${mixed.map((item) => item.table).join(", ")}`);
}

function ownerTables(db: SqliteDatabase) {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").pluck().all() as string[];
  return tables.filter((table) => !AGENT_CONTROL_TABLES.includes(table as typeof AGENT_CONTROL_TABLES[number]) &&
    (db.pragma(`table_info(${quoteIdentifier(table)})`) as Array<{ name: string }>).some((column) => column.name === "user_id"));
}

function tableCount(db: SqliteDatabase, table: string) {
  return tableExists(db, table) ? Number(db.prepare(`SELECT COUNT(*) FROM ${quoteIdentifier(table)}`).pluck().get()) : 0;
}

function tableExists(db: SqliteDatabase, table: string) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table));
}

function foreignKeyViolationCount(db: SqliteDatabase) {
  return (db.pragma("foreign_key_check") as unknown[]).length;
}

function integrityCheck(db: SqliteDatabase) {
  return String(db.pragma("integrity_check", { simple: true }));
}

function sha256File(path: string) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function applyControlSchema(db: SqliteDatabase, appliedAt: string) {
  db.transaction(() => {
    for (const statement of controlSchemaStatements) db.exec(statement);
    db.prepare("INSERT INTO control_schema_version(version, applied_at) VALUES (?, ?) ON CONFLICT(version) DO NOTHING").run(CONTROL_SCHEMA_VERSION, appliedAt);
  })();
}

function quoteIdentifier(value: string) {
  return `"${value.replaceAll('"', '""')}"`;
}

function validateSubject(value: string) {
  const subject = value.trim();
  if (!subject || subject === LOCAL_OWNER || subject.length > SUBJECT_MAX_LENGTH || /[\u0000-\u001f\u007f]/.test(subject)) {
    throw new Error("--to-sub must be a non-local printable Subject of at most 512 characters");
  }
  return subject;
}

function assertDatabaseId(value: string) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) throw new Error("databaseId must be a UUID v4");
}

function secureDirectory(path:string){
  mkdirSync(path,{recursive:true,mode:0o700});
  chmodSync(path,0o700);
}

function parseCli(argv: string[]) {
  const value = (name: string) => {
    const index = argv.indexOf(name);
    return index < 0 ? undefined : argv[index + 1];
  };
  const targetSubject = value("--to-sub");
  if (!targetSubject) throw new Error("Usage: npm run identity:migrate-local-owner -- --to-sub <portal-subject-id> [--apply]");
  return {
    sourcePath: value("--source") ?? process.env.DATABASE_PATH ?? "data/investrace.sqlite",
    controlDatabasePath: value("--control-db") ?? process.env.INVESTRACE_CONTROL_DATABASE_PATH ?? "data/control/investrace-control.sqlite",
    userDatabaseRoot: value("--user-db-root") ?? process.env.INVESTRACE_USER_DATABASE_ROOT ?? "data/users",
    artifactDirectory: value("--artifact-dir"),
    targetSubject,
    apply: argv.includes("--apply"),
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  migrateLocalOwner(parseCli(process.argv.slice(2)))
    .then((report) => process.stdout.write(`${JSON.stringify(report, null, 2)}\n`))
    .catch((error) => { process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`); process.exitCode = 1; });
}
