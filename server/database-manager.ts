import { chmodSync, existsSync, mkdirSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { dirname, resolve } from "node:path";
import BetterSqlite3, { type Database as SqliteDatabase } from "better-sqlite3";
import {
  CONTROL_SCHEMA_VERSION,
  controlSchemaStatements,
} from "../db/control-schema";
import { currentBusinessSchemaVersion, openDatabase, requiredBusinessSchemaVersion, type AppDatabase } from "./db";

const SUBJECT_MAX_LENGTH = 512;
const DATABASE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type ServiceUserStatus = "provisioning" | "migrating" | "active" | "migration_failed" | "disabled";

export type ServiceUserRecord = {
  subjectId: string;
  databaseId: string;
  status: ServiceUserStatus;
  createdAt: string;
  lastSeenAt: string;
};

export type UserDatabaseLease = {
  subjectId: string;
  databaseId: string;
  filename: string;
  db: AppDatabase;
  sqlite: SqliteDatabase;
  release: () => void;
};

export type ControlPairingSession = {
  id: string;
  deviceCodeHash: string;
  userCode: string;
  clientId: string;
  label: string;
  requestedScopesJson: string;
  status: string;
  expiresAt: string;
  approvedBySubjectId: string | null;
  approvedAt: string | null;
  consumedAt: string | null;
  createdAt: string;
};

export type ControlAgentAccessToken = {
  id: string;
  tokenHash: string;
  subjectId: string;
  databaseId: string;
  clientId: string;
  label: string;
  scopesJson: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
};

export class UserDatabaseCapacityError extends Error {
  readonly code = "user_database_capacity_reached";

  constructor(readonly limit: number) {
    super(`No user database connection is available within the configured limit (${limit})`);
  }
}

export class UserDatabaseUnavailableError extends Error {
  readonly code = "user_database_unavailable";

  constructor(readonly status: ServiceUserStatus) {
    super(`User database is not active (${status})`);
  }
}

export class UserDatabaseMigrationRequiredError extends Error {
  readonly code="user_database_migration_required";
  constructor(readonly currentVersion:number,readonly requiredVersion:number){
    super(`User database schema ${currentVersion} must be upgraded to ${requiredVersion}`);
  }
}

type CachedConnection = {
  subjectId: string;
  databaseId: string;
  filename: string;
  db: AppDatabase;
  sqlite: SqliteDatabase;
  references: number;
  lastUsedAt: number;
};

type DatabaseManagerOptions = {
  controlDatabasePath?: string;
  userDatabaseRoot?: string;
  maxOpenDatabases?: number;
  idleMs?: number;
  now?: () => Date;
};

export class DatabaseManager {
  readonly control: SqliteDatabase;
  readonly controlDatabasePath: string;
  readonly userDatabaseRoot: string;
  readonly maxOpenDatabases: number;
  readonly idleMs: number;

  private readonly now: () => Date;
  private readonly connections = new Map<string, CachedConnection>();
  private readonly sweepTimer: ReturnType<typeof setInterval>;
  private closed = false;

  constructor(options: DatabaseManagerOptions = {}) {
    this.controlDatabasePath = resolve(
      options.controlDatabasePath ??
        process.env.INVESTRACE_CONTROL_DATABASE_PATH ??
        "data/control/investrace-control.sqlite",
    );
    this.userDatabaseRoot = resolve(
      options.userDatabaseRoot ??
        process.env.INVESTRACE_USER_DATABASE_ROOT ??
        "data/users",
    );
    this.maxOpenDatabases = positiveInteger(
      options.maxOpenDatabases ?? process.env.INVESTRACE_MAX_OPEN_USER_DATABASES ?? 32,
      "maxOpenDatabases",
    );
    this.idleMs = positiveInteger(
      options.idleMs ?? process.env.INVESTRACE_USER_DATABASE_IDLE_MS ?? 300_000,
      "idleMs",
    );
    this.now = options.now ?? (() => new Date());

    secureDirectory(dirname(this.controlDatabasePath));
    secureDirectory(this.userDatabaseRoot);
    this.control = new BetterSqlite3(this.controlDatabasePath);
    chmodSync(this.controlDatabasePath, 0o600);
    this.control.pragma("journal_mode = WAL");
    this.control.pragma("foreign_keys = ON");
    this.control.pragma("busy_timeout = 5000");
    this.applyControlSchema();
    this.recoverProvisioningUsers();
    this.recoverMigratingUsers();

    const sweepEveryMs = Math.max(1_000, Math.min(this.idleMs, 60_000));
    this.sweepTimer = setInterval(() => this.sweepIdle(), sweepEveryMs);
    this.sweepTimer.unref();
  }

  acquire(subjectId: string): UserDatabaseLease {
    this.assertOpen();
    const subject = validateSubject(subjectId);
    const user = this.ensureUser(subject);
    if (user.status !== "active") throw new UserDatabaseUnavailableError(user.status);

    this.sweepIdle();
    let cached = this.connections.get(user.databaseId);
    if (!cached) {
      this.evictForCapacity();
      const filename = this.filenameForDatabaseId(user.databaseId);
      const connection = openDatabase(filename,{migrate:false});
      try{
        const currentVersion=currentBusinessSchemaVersion(connection.sqlite);const requiredVersion=requiredBusinessSchemaVersion();
        if(currentVersion<requiredVersion)throw new UserDatabaseMigrationRequiredError(currentVersion,requiredVersion);
        verifyBusinessDatabaseOwner(connection.sqlite, subject);
      }catch(error){connection.sqlite.close();throw error;}
      cached = {
        subjectId: subject,
        databaseId: user.databaseId,
        filename,
        db: connection.db,
        sqlite: connection.sqlite,
        references: 0,
        lastUsedAt: this.now().getTime(),
      };
      this.connections.set(user.databaseId, cached);
    }
    if (cached.subjectId !== subject) {
      throw new Error("A cached database was resolved for a different subject");
    }

    cached.references += 1;
    cached.lastUsedAt = this.now().getTime();
    let released = false;
    return {
      subjectId: subject,
      databaseId: user.databaseId,
      filename: cached.filename,
      db: cached.db,
      sqlite: cached.sqlite,
      release: () => {
        if (released) return;
        released = true;
        cached!.references -= 1;
        cached!.lastUsedAt = this.now().getTime();
      },
    };
  }

  resolveUser(subjectId: string): ServiceUserRecord | null {
    const subject = validateSubject(subjectId);
    const row = this.control
      .prepare(
        `SELECT subject_id, database_id, status, created_at, last_seen_at
         FROM service_users WHERE subject_id = ?`,
      )
      .get(subject) as ControlUserRow | undefined;
    return row ? serializeUser(row) : null;
  }

  createPairing(input: {
    id: string;
    deviceCodeHash: string;
    userCode: string;
    clientId: string;
    label: string;
    requestedScopesJson: string;
    expiresAt: string;
    createdAt: string;
  }) {
    this.assertOpen();
    this.control.prepare(
      `INSERT INTO agent_pairing_sessions(
        id, device_code_hash, user_code, client_id, label, requested_scopes_json,
        status, expires_at, approved_by_subject_id, approved_at, consumed_at, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, NULL, NULL, NULL, ?)`,
    ).run(
      input.id,
      input.deviceCodeHash,
      input.userCode,
      input.clientId,
      input.label,
      input.requestedScopesJson,
      input.expiresAt,
      input.createdAt,
    );
    return this.findPairingByUserCode(input.userCode)!;
  }

  findPairingByUserCode(userCode: string) {
    const row = this.control.prepare(
      `SELECT * FROM agent_pairing_sessions WHERE user_code = ?`,
    ).get(userCode.trim().toUpperCase()) as ControlPairingRow | undefined;
    return row ? serializePairing(row) : null;
  }

  findPairingByDeviceHash(deviceCodeHash: string) {
    const row = this.control.prepare(
      `SELECT * FROM agent_pairing_sessions WHERE device_code_hash = ?`,
    ).get(deviceCodeHash) as ControlPairingRow | undefined;
    return row ? serializePairing(row) : null;
  }

  approvePairing(pairingId: string, subjectId: string, approvedAt: string) {
    const subject = validateSubject(subjectId);
    this.ensureUser(subject);
    const result = this.control.prepare(
      `UPDATE agent_pairing_sessions
       SET status = 'approved', approved_by_subject_id = ?, approved_at = ?
       WHERE id = ? AND status = 'pending' AND expires_at > ?`,
    ).run(subject, approvedAt, pairingId, approvedAt);
    return result.changes === 1;
  }

  denyPairing(pairingId: string) {
    return this.control.prepare(
      `UPDATE agent_pairing_sessions SET status = 'denied'
       WHERE id = ? AND status = 'pending'`,
    ).run(pairingId).changes === 1;
  }

  expirePairing(pairingId: string) {
    this.control.prepare(
      `UPDATE agent_pairing_sessions SET status = 'expired'
       WHERE id = ? AND status = 'pending'`,
    ).run(pairingId);
  }

  consumePairing(input: {
    pairingId: string;
    tokenId: string;
    tokenHash: string;
    createdAt: string;
  }) {
    return this.control.transaction(() => {
      const pairing = this.control.prepare(
        `SELECT * FROM agent_pairing_sessions WHERE id = ?`,
      ).get(input.pairingId) as ControlPairingRow | undefined;
      if (!pairing || pairing.status !== "approved" || !pairing.approved_by_subject_id) {
        throw new Error("Pairing is not approved");
      }
      const user = this.resolveUser(pairing.approved_by_subject_id);
      if (!user || user.status !== "active") throw new Error("Pairing user database is not active");
      this.control.prepare(
        `INSERT INTO agent_access_tokens(
          id, token_hash, subject_id, database_id, client_id, label, scopes_json,
          created_at, last_used_at, revoked_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL)`,
      ).run(
        input.tokenId,
        input.tokenHash,
        user.subjectId,
        user.databaseId,
        pairing.client_id,
        pairing.label,
        pairing.requested_scopes_json,
        input.createdAt,
      );
      const consumed = this.control.prepare(
        `UPDATE agent_pairing_sessions SET status = 'consumed', consumed_at = ?
         WHERE id = ? AND status = 'approved'`,
      ).run(input.createdAt, input.pairingId);
      if (consumed.changes !== 1) throw new Error("Pairing was consumed concurrently");
      return {
        pairing: serializePairing({ ...pairing, status: "consumed", consumed_at: input.createdAt }),
        token: this.findAgentAccessTokenByHash(input.tokenHash)!,
      };
    })();
  }

  findAgentAccessTokenByHash(tokenHash: string) {
    const row = this.control.prepare(
      `SELECT token.* FROM agent_access_tokens token
       JOIN service_users user
         ON user.subject_id = token.subject_id AND user.database_id = token.database_id
       WHERE token.token_hash = ? AND token.revoked_at IS NULL AND user.status = 'active'`,
    ).get(tokenHash) as ControlAgentTokenRow | undefined;
    return row ? serializeAgentToken(row) : null;
  }

  touchAgentAccessToken(tokenId: string, usedAt: string) {
    this.control.prepare(
      `UPDATE agent_access_tokens SET last_used_at = ? WHERE id = ? AND revoked_at IS NULL`,
    ).run(usedAt, tokenId);
  }

  listAgentAccessTokens(subjectId: string) {
    const subject = validateSubject(subjectId);
    const rows = this.control.prepare(
      `SELECT * FROM agent_access_tokens WHERE subject_id = ? ORDER BY created_at DESC`,
    ).all(subject) as ControlAgentTokenRow[];
    return rows.map(serializeAgentToken);
  }

  revokeAgentAccessToken(subjectId: string, tokenId: string, revokedAt: string) {
    const subject = validateSubject(subjectId);
    return this.control.prepare(
      `UPDATE agent_access_tokens SET revoked_at = ?
       WHERE id = ? AND subject_id = ? AND revoked_at IS NULL`,
    ).run(revokedAt, tokenId, subject).changes === 1;
  }

  listUsers(options: { limit?: number; offset?: number; status?: ServiceUserStatus } = {}) {
    const limit = positiveInteger(options.limit ?? 100, "limit");
    const offset = nonNegativeInteger(options.offset ?? 0, "offset");
    const rows = options.status
      ? (this.control
          .prepare(
            `SELECT subject_id, database_id, status, created_at, last_seen_at
             FROM service_users WHERE status = ? ORDER BY created_at, subject_id LIMIT ? OFFSET ?`,
          )
          .all(options.status, limit, offset) as ControlUserRow[])
      : (this.control
          .prepare(
            `SELECT subject_id, database_id, status, created_at, last_seen_at
             FROM service_users ORDER BY created_at, subject_id LIMIT ? OFFSET ?`,
          )
          .all(limit, offset) as ControlUserRow[]);
    return rows.map(serializeUser);
  }

  async forEachActiveUser(
    callback: (lease: UserDatabaseLease, user: ServiceUserRecord) => Promise<void> | void,
    options: { concurrency?: number; pageSize?: number } = {},
  ) {
    const concurrency = positiveInteger(options.concurrency ?? 2, "concurrency");
    const pageSize = positiveInteger(options.pageSize ?? 100, "pageSize");
    let offset = 0;
    let processed = 0;
    while (true) {
      const users = this.listUsers({ status: "active", limit: pageSize, offset });
      if (users.length === 0) break;
      for (let index = 0; index < users.length; index += concurrency) {
        const batch = users.slice(index, index + concurrency);
        await Promise.all(batch.map(async (user) => {
          const lease = this.acquire(user.subjectId);
          try {
            await callback(lease, user);
          } finally {
            lease.release();
          }
        }));
        processed += batch.length;
      }
      offset += users.length;
      if (users.length < pageSize) break;
    }
    return processed;
  }

  sweepIdle() {
    if (this.closed) return 0;
    const cutoff = this.now().getTime() - this.idleMs;
    let closed = 0;
    for (const [databaseId, connection] of this.connections) {
      if (connection.references !== 0 || connection.lastUsedAt > cutoff) continue;
      connection.sqlite.close();
      this.connections.delete(databaseId);
      closed += 1;
    }
    return closed;
  }

  stats() {
    let activeLeases = 0;
    for (const connection of this.connections.values()) activeLeases += connection.references;
    return {
      openDatabases: this.connections.size,
      activeLeases,
      maxOpenDatabases: this.maxOpenDatabases,
    };
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.sweepTimer);
    for (const connection of this.connections.values()) connection.sqlite.close();
    this.connections.clear();
    this.control.close();
  }

  private applyControlSchema() {
    this.control.transaction(() => {
      for (const statement of controlSchemaStatements) this.control.exec(statement);
      this.control
        .prepare(
          `INSERT INTO control_schema_version(version, applied_at)
           VALUES (?, ?) ON CONFLICT(version) DO NOTHING`,
        )
        .run(CONTROL_SCHEMA_VERSION, this.now().toISOString());
    })();
  }

  private recoverProvisioningUsers() {
    const rows = this.control
      .prepare(
        `SELECT subject_id, database_id, status, created_at, last_seen_at
         FROM service_users WHERE status = 'provisioning'`,
      )
      .all() as ControlUserRow[];
    for (const row of rows) {
      try {
        this.provisionBusinessDatabase(row.subject_id, row.database_id);
        this.control
          .prepare("UPDATE service_users SET status = 'active', last_seen_at = ? WHERE subject_id = ?")
          .run(this.now().toISOString(), row.subject_id);
      } catch {
        this.control
          .prepare("UPDATE service_users SET status = 'migration_failed' WHERE subject_id = ?")
          .run(row.subject_id);
      }
    }
  }

  private recoverMigratingUsers() {
    const rows = this.control
      .prepare(
        `SELECT subject_id, database_id, status, created_at, last_seen_at
         FROM service_users WHERE status = 'migrating'`,
      )
      .all() as ControlUserRow[];
    for (const row of rows) {
      const filename = this.filenameForDatabaseId(row.database_id);
      try {
        if (!existsSync(filename)) throw new Error("Migrated database was not published");
        const sqlite = new BetterSqlite3(filename, { readonly: true });
        try {
          verifyBusinessDatabaseOwner(sqlite, row.subject_id);
          if (sqlite.pragma("integrity_check", { simple: true }) !== "ok") throw new Error("Migrated database failed integrity check");
        } finally {
          sqlite.close();
        }
        this.control.prepare(
          "UPDATE service_users SET status = 'active', last_seen_at = ? WHERE subject_id = ? AND status = 'migrating'",
        ).run(this.now().toISOString(), row.subject_id);
      } catch {
        this.control.prepare(
          "UPDATE service_users SET status = 'migration_failed' WHERE subject_id = ? AND status = 'migrating'",
        ).run(row.subject_id);
      }
    }
  }

  private ensureUser(subjectId: string) {
    const existing = this.resolveUser(subjectId);
    if (existing) {
      if (existing.status === "active") {
        this.control
          .prepare("UPDATE service_users SET last_seen_at = ? WHERE subject_id = ?")
          .run(this.now().toISOString(), subjectId);
        return { ...existing, lastSeenAt: this.now().toISOString() };
      }
      return existing;
    }

    const databaseId = randomUUID();
    const timestamp = this.now().toISOString();
    this.control
      .prepare(
        `INSERT INTO service_users(subject_id, database_id, status, created_at, last_seen_at)
         VALUES (?, ?, 'provisioning', ?, ?)`,
      )
      .run(subjectId, databaseId, timestamp, timestamp);
    try {
      this.provisionBusinessDatabase(subjectId, databaseId);
      this.control
        .prepare("UPDATE service_users SET status = 'active', last_seen_at = ? WHERE subject_id = ?")
        .run(timestamp, subjectId);
    } catch (error) {
      this.control
        .prepare("UPDATE service_users SET status = 'migration_failed' WHERE subject_id = ?")
        .run(subjectId);
      throw error;
    }
    return this.resolveUser(subjectId)!;
  }

  private provisionBusinessDatabase(subjectId: string, databaseId: string) {
    const filename = this.filenameForDatabaseId(databaseId);
    secureDirectory(dirname(filename));
    const connection = openDatabase(filename);
    chmodSync(filename, 0o600);
    try {
      connection.sqlite.exec(
        `CREATE TABLE IF NOT EXISTS investrace_database_owner (
          subject_id TEXT PRIMARY KEY,
          created_at TEXT NOT NULL
        )`,
      );
      const owners = connection.sqlite
        .prepare("SELECT subject_id FROM investrace_database_owner")
        .all() as Array<{ subject_id: string }>;
      if (owners.length === 0) {
        connection.sqlite
          .prepare("INSERT INTO investrace_database_owner(subject_id, created_at) VALUES (?, ?)")
          .run(subjectId, this.now().toISOString());
      } else if (owners.length !== 1 || owners[0].subject_id !== subjectId) {
        throw new Error("Business database owner does not match the requested subject");
      }
    } finally {
      connection.sqlite.close();
    }
  }

  private filenameForDatabaseId(databaseId: string) {
    if (!DATABASE_ID.test(databaseId)) throw new Error("Invalid database id in control database");
    const directory = resolve(this.userDatabaseRoot, databaseId);
    const filename = resolve(directory, "investrace.sqlite");
    if (dirname(filename) !== directory || !filename.startsWith(`${this.userDatabaseRoot}/`)) {
      throw new Error("Resolved user database path escapes the configured root");
    }
    return filename;
  }

  private evictForCapacity() {
    if (this.connections.size < this.maxOpenDatabases) return;
    const candidate = [...this.connections.values()]
      .filter((connection) => connection.references === 0)
      .sort((left, right) => left.lastUsedAt - right.lastUsedAt)[0];
    if (!candidate) throw new UserDatabaseCapacityError(this.maxOpenDatabases);
    candidate.sqlite.close();
    this.connections.delete(candidate.databaseId);
  }

  private assertOpen() {
    if (this.closed) throw new Error("DatabaseManager is closed");
  }
}

type ControlUserRow = {
  subject_id: string;
  database_id: string;
  status: ServiceUserStatus;
  created_at: string;
  last_seen_at: string;
};

type ControlPairingRow = {
  id: string;
  device_code_hash: string;
  user_code: string;
  client_id: string;
  label: string;
  requested_scopes_json: string;
  status: string;
  expires_at: string;
  approved_by_subject_id: string | null;
  approved_at: string | null;
  consumed_at: string | null;
  created_at: string;
};

type ControlAgentTokenRow = {
  id: string;
  token_hash: string;
  subject_id: string;
  database_id: string;
  client_id: string;
  label: string;
  scopes_json: string;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
};

function serializeUser(row: ControlUserRow): ServiceUserRecord {
  return {
    subjectId: row.subject_id,
    databaseId: row.database_id,
    status: row.status,
    createdAt: row.created_at,
    lastSeenAt: row.last_seen_at,
  };
}

function serializePairing(row: ControlPairingRow): ControlPairingSession {
  return {
    id: row.id,
    deviceCodeHash: row.device_code_hash,
    userCode: row.user_code,
    clientId: row.client_id,
    label: row.label,
    requestedScopesJson: row.requested_scopes_json,
    status: row.status,
    expiresAt: row.expires_at,
    approvedBySubjectId: row.approved_by_subject_id,
    approvedAt: row.approved_at,
    consumedAt: row.consumed_at,
    createdAt: row.created_at,
  };
}

function serializeAgentToken(row: ControlAgentTokenRow): ControlAgentAccessToken {
  return {
    id: row.id,
    tokenHash: row.token_hash,
    subjectId: row.subject_id,
    databaseId: row.database_id,
    clientId: row.client_id,
    label: row.label,
    scopesJson: row.scopes_json,
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at,
    revokedAt: row.revoked_at,
  };
}

function validateSubject(value: string) {
  const subject = value.trim();
  if (!subject || subject.length > SUBJECT_MAX_LENGTH || /[\u0000-\u001f\u007f]/.test(subject)) {
    throw new Error("subjectId must be a non-empty printable string of at most 512 characters");
  }
  return subject;
}

function positiveInteger(value: string | number, label: string) {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) throw new Error(`${label} must be a positive integer`);
  return parsed;
}

function nonNegativeInteger(value: number, label: string) {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error(`${label} must be a non-negative integer`);
  return value;
}

function verifyBusinessDatabaseOwner(sqlite: SqliteDatabase, subjectId: string) {
  if (!existsSync(sqlite.name)) throw new Error("Business database file is missing");
  const owners = sqlite
    .prepare("SELECT subject_id FROM investrace_database_owner")
    .all() as Array<{ subject_id: string }>;
  if (owners.length !== 1 || owners[0].subject_id !== subjectId) {
    throw new Error("Business database owner does not match the authenticated subject");
  }
}

function secureDirectory(path:string){
  mkdirSync(path,{recursive:true,mode:0o700});
  chmodSync(path,0o700);
}
