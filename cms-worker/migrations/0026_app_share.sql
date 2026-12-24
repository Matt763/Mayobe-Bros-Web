-- "Share app" (src/app-share.js): each time the owner or an administrator opens the download page a row with a new private key,
-- open for 24 hours or until closed by hand; and who pressed a download button, one row per browser per link (only a hash of a
-- random cookie, never an address). No foreign keys: a removed account leaves its shares in the count.
CREATE TABLE app_shares (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  key TEXT NOT NULL UNIQUE,
  created_by INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  stopped_at INTEGER
);
CREATE TABLE app_downloads (
  share_id INTEGER NOT NULL,
  visitor TEXT NOT NULL,
  platform TEXT NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (share_id, visitor)
);
