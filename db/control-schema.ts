export const CONTROL_SCHEMA_VERSION = 1;

export const controlSchemaStatements = [
  `CREATE TABLE IF NOT EXISTS control_schema_version (
    version INTEGER PRIMARY KEY,
    applied_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS service_users (
    subject_id TEXT PRIMARY KEY,
    database_id TEXT NOT NULL UNIQUE,
    status TEXT NOT NULL CHECK (status IN ('provisioning', 'migrating', 'active', 'migration_failed', 'disabled')),
    created_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS service_users_status_seen_idx
    ON service_users(status, last_seen_at)`,
  `CREATE TABLE IF NOT EXISTS agent_pairing_sessions (
    id TEXT PRIMARY KEY,
    device_code_hash TEXT NOT NULL UNIQUE,
    user_code TEXT NOT NULL UNIQUE,
    client_id TEXT NOT NULL,
    label TEXT NOT NULL,
    requested_scopes_json TEXT NOT NULL,
    status TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    approved_by_subject_id TEXT REFERENCES service_users(subject_id),
    approved_at TEXT,
    consumed_at TEXT,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS control_pairing_status_expires_idx
    ON agent_pairing_sessions(status, expires_at)`,
  `CREATE INDEX IF NOT EXISTS control_pairing_subject_created_idx
    ON agent_pairing_sessions(approved_by_subject_id, created_at)`,
  `CREATE TABLE IF NOT EXISTS agent_access_tokens (
    id TEXT PRIMARY KEY,
    token_hash TEXT NOT NULL UNIQUE,
    subject_id TEXT NOT NULL REFERENCES service_users(subject_id),
    database_id TEXT NOT NULL,
    client_id TEXT NOT NULL,
    label TEXT NOT NULL,
    scopes_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    last_used_at TEXT,
    revoked_at TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS control_agent_tokens_subject_created_idx
    ON agent_access_tokens(subject_id, created_at)`,
  `CREATE TABLE IF NOT EXISTS database_migration_runs (
    id TEXT PRIMARY KEY,
    database_id TEXT NOT NULL,
    target_version TEXT NOT NULL,
    status TEXT NOT NULL,
    started_at TEXT NOT NULL,
    completed_at TEXT,
    error_code TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS database_migration_runs_database_started_idx
    ON database_migration_runs(database_id, started_at)`,
] as const;
