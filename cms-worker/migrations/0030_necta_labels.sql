-- NECTA Results, exams the website has no label for yet (scripts/lib/results-exams.mjs). necta_labels: one row per exam (gatce), written when the
-- owner adds its label in the app; it says what the label is called and which known exam NECTA's pages are like (`reads`: dsee, dpee, csee, ftna).
-- necta_found.reads: what the check found out about an exam it does not know; '' = nothing (its pages cannot be read yet, or it is a known exam).
-- necta_runs.reads: the same for the run, so that every later step reads the pages in the same way.
CREATE TABLE necta_labels (
  exam TEXT PRIMARY KEY,
  reads TEXT NOT NULL,
  name TEXT NOT NULL,
  about TEXT NOT NULL,
  created_by INTEGER,
  updated_at INTEGER NOT NULL
);
ALTER TABLE necta_found ADD COLUMN reads TEXT NOT NULL DEFAULT '';
ALTER TABLE necta_runs ADD COLUMN reads TEXT NOT NULL DEFAULT '';
