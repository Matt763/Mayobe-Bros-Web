-- NECTA Results, the app's screen: the check for new results (one row, one at a time), what it found, and what the preview needs.
-- necta_check: `ticket` lets one request to mayobebros.com/necta-run/check/<ticket> do the check that was asked for; `lease` = until when it may take.
-- `mail_fails`, `mail_next`: emails to the owner that failed in a row, and when the next attempt may be made.
-- necta_found: exam-years on NECTA's pages that the site does not have. `ignored_at`: put away by the owner; `told_at`: the email was sent.
-- necta_runs: `told` = the last change the owner was emailed about; `preview` = the private address, good until `preview_until`.
CREATE TABLE necta_check (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  auto INTEGER NOT NULL DEFAULT 1,
  at INTEGER,
  ok INTEGER NOT NULL DEFAULT 1,
  note TEXT NOT NULL DEFAULT '',
  asked_at INTEGER NOT NULL DEFAULT 0,
  asked_by INTEGER,
  ticket TEXT,
  lease INTEGER NOT NULL DEFAULT 0,
  mail_fails INTEGER NOT NULL DEFAULT 0,
  mail_next INTEGER NOT NULL DEFAULT 0
);
INSERT INTO necta_check (id) VALUES (1);
CREATE TABLE necta_found (
  exam TEXT PRIMARY KEY,
  address TEXT NOT NULL,
  schools INTEGER,
  guess INTEGER NOT NULL DEFAULT 0,
  first_at INTEGER NOT NULL,
  ignored_at INTEGER,
  told_at INTEGER
);
ALTER TABLE necta_runs ADD COLUMN cover INTEGER NOT NULL DEFAULT 0;
ALTER TABLE necta_runs ADD COLUMN preview TEXT;
ALTER TABLE necta_runs ADD COLUMN preview_until INTEGER;
ALTER TABLE necta_runs ADD COLUMN opened INTEGER NOT NULL DEFAULT 0;
ALTER TABLE necta_runs ADD COLUMN told TEXT NOT NULL DEFAULT '';
