-- D1 applies each migration atomically; do not add BEGIN/COMMIT here.
-- Every legacy row is copied. An id outside 1..10000 violates the number CHECK
-- and aborts the entire migration rather than silently discarding records.
CREATE TABLE sites_v2 (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  number TEXT NOT NULL UNIQUE CHECK(typeof(number) = 'text' AND length(number) = 8
    AND number GLOB '2027[0-9][0-9][0-9][0-9]'),
  domain TEXT NOT NULL COLLATE NOCASE UNIQUE CHECK(length(domain) BETWEEN 3 AND 253),
  url TEXT NOT NULL CHECK(length(url) BETWEEN 3 AND 2048),
  name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 80),
  webmaster_name TEXT NOT NULL CHECK(length(webmaster_name) BETWEEN 1 AND 40),
  description TEXT NOT NULL DEFAULT '' CHECK(length(description) <= 280),
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'approved', 'rejected')),
  created_at TEXT NOT NULL,
  submitted_at TEXT,
  approved_at TEXT,
  rejection_reason TEXT,
  reviewed_at TEXT,
  reviewed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  CHECK(status != 'approved' OR (submitted_at IS NOT NULL AND approved_at IS NOT NULL)),
  CHECK(status != 'rejected' OR (submitted_at IS NOT NULL AND rejection_reason IS NOT NULL))
);

INSERT INTO sites_v2 (id, user_id, number, domain, url, name, webmaster_name,
  description, status, created_at, submitted_at, approved_at, rejection_reason, reviewed_at, reviewed_by)
SELECT s.id, s.user_id, printf('%08d', 20270000 + s.id - 1), s.domain,
  'https://' || s.domain || '/', s.name, u.name, s.description, s.status,
  s.created_at, s.created_at, s.approved_at, s.rejection_reason,
  CASE WHEN s.status = 'approved' THEN s.approved_at ELSE NULL END, NULL
FROM sites s LEFT JOIN users u ON u.id = s.user_id;

-- Keep the AUTOINCREMENT high-water mark, including previously deleted ids.
UPDATE sqlite_sequence SET seq = MAX(seq, COALESCE((SELECT seq FROM sqlite_sequence WHERE name = 'sites'), 0))
  WHERE name = 'sites_v2';
DROP TABLE sites;
ALTER TABLE sites_v2 RENAME TO sites;
CREATE INDEX sites_owner ON sites(user_id, created_at DESC);
CREATE INDEX sites_public ON sites(status, approved_at DESC, id DESC);
CREATE INDEX sites_review ON sites(status, submitted_at, id DESC);
