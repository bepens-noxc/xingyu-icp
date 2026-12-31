PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL COLLATE NOCASE UNIQUE CHECK(length(email) BETWEEN 5 AND 254),
  name TEXT NOT NULL CHECK(length(name) BETWEEN 2 AND 40),
  password_hash TEXT NOT NULL,
  password_salt TEXT NOT NULL,
  password_iterations INTEGER NOT NULL CHECK(password_iterations >= 100000),
  is_admin INTEGER NOT NULL DEFAULT 0 CHECK(is_admin IN (0, 1)),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires_at);

CREATE TABLE IF NOT EXISTS sites (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  domain TEXT NOT NULL COLLATE NOCASE UNIQUE CHECK(length(domain) BETWEEN 3 AND 253),
  name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 80),
  description TEXT NOT NULL DEFAULT '' CHECK(length(description) <= 280),
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'approved', 'rejected')),
  verification_token TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  verified_at TEXT,
  approved_at TEXT,
  rejection_reason TEXT,
  CHECK(status != 'approved' OR (verified_at IS NOT NULL AND approved_at IS NOT NULL)),
  CHECK(status != 'rejected' OR rejection_reason IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS sites_owner ON sites(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS sites_public ON sites(status, approved_at DESC, id DESC);
