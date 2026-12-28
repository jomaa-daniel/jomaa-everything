export const accountSchema = `
      CREATE TABLE IF NOT EXISTS accounts (username TEXT PRIMARY KEY, password_hash TEXT NOT NULL, created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS account_grants (username TEXT NOT NULL REFERENCES accounts(username) ON DELETE CASCADE, node TEXT NOT NULL, scope TEXT NOT NULL, PRIMARY KEY(username, node, scope));
      CREATE TABLE IF NOT EXISTS invite_grants (id TEXT NOT NULL REFERENCES invites(id) ON DELETE CASCADE, node TEXT NOT NULL, scope TEXT NOT NULL, PRIMARY KEY(id, node, scope));
      CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, username TEXT NOT NULL REFERENCES accounts(username) ON DELETE CASCADE, expires_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS owner_sessions (token_hash TEXT PRIMARY KEY, password_tag TEXT NOT NULL, expires_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS invites (id TEXT PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS pico_boards (
        id TEXT PRIMARY KEY, created_at INTEGER NOT NULL,
        username TEXT REFERENCES accounts(username) ON DELETE CASCADE,
        invite_id TEXT UNIQUE REFERENCES invites(id) ON DELETE CASCADE,
        snapshot TEXT NOT NULL, CHECK (username IS NOT NULL OR invite_id IS NOT NULL));
      CREATE TABLE IF NOT EXISTS invite_outcomes (id TEXT PRIMARY KEY REFERENCES invites(id) ON DELETE CASCADE, username TEXT, joined_at INTEGER, revoked_at INTEGER);
      CREATE TABLE IF NOT EXISTS invite_access (id TEXT NOT NULL REFERENCES invites(id) ON DELETE CASCADE, day TEXT NOT NULL, count INTEGER NOT NULL, last_access_at INTEGER NOT NULL, PRIMARY KEY(id, day));`;
