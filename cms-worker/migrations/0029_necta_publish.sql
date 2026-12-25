-- NECTA Results, publishing and taking off (necta-publish/). `step`: '' before Publish; then files > list > post > site > check > older > done, or for
-- taking off off-post > off-site > off-list > off-files > done. Each step can be repeated without harm. `commit_oid`: the website's commit that is
-- waited for. `acted_by`: who pressed the button (named in the commit). `sent`: 1 = this run began to write to the website's bucket. `listed`: 1 = it
-- set out to put its exam on the live list, 2 = it went live. Cancel takes back only what these two say. `unbuilt`: 1 = taking off went on although the website could not be built.
ALTER TABLE necta_runs ADD COLUMN step TEXT NOT NULL DEFAULT '';
ALTER TABLE necta_runs ADD COLUMN step_tries INTEGER NOT NULL DEFAULT 0;
ALTER TABLE necta_runs ADD COLUMN step_next INTEGER NOT NULL DEFAULT 0;
ALTER TABLE necta_runs ADD COLUMN step_at INTEGER NOT NULL DEFAULT 0;
ALTER TABLE necta_runs ADD COLUMN commit_oid TEXT;
ALTER TABLE necta_runs ADD COLUMN acted_by INTEGER;
ALTER TABLE necta_runs ADD COLUMN sent INTEGER NOT NULL DEFAULT 0;
ALTER TABLE necta_runs ADD COLUMN listed INTEGER NOT NULL DEFAULT 0;
ALTER TABLE necta_runs ADD COLUMN unbuilt INTEGER NOT NULL DEFAULT 0;
-- The files to copy, in parts: files first..last-1 of one bundle. A part is taken with a lease; one that was interrupted is written again.
CREATE TABLE necta_parts (
  run_id INTEGER NOT NULL,
  n INTEGER NOT NULL,
  step TEXT NOT NULL,
  bundle TEXT NOT NULL,
  first INTEGER NOT NULL,
  last INTEGER NOT NULL,
  lease INTEGER NOT NULL DEFAULT 0,
  tries INTEGER NOT NULL DEFAULT 0,
  done INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (run_id, step, n)
) WITHOUT ROWID;
-- One publisher at a time for the whole website, whichever run it works on.
CREATE TABLE necta_publisher (id INTEGER PRIMARY KEY CHECK (id = 1), run_id INTEGER, holder TEXT, beat INTEGER NOT NULL DEFAULT 0, sent_at INTEGER NOT NULL DEFAULT 0);
INSERT INTO necta_publisher (id) VALUES (1);
