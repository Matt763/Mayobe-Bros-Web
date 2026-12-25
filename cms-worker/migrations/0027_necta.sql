-- NECTA Results (necta-worker/ and the app's menu): one row per run of one exam-year, and every change of its state. `active` is 1 while a run is
-- not finished and NULL afterwards, so the database itself refuses a second run. `holder` is the one worker that may ask NECTA now; `beat` is
-- when it last did.
-- `ask`: what a stop needs: 'number' = the owner may say the number of schools is right (then `accepted` holds that number), 'pages' = Try again
-- asks NECTA again for the blank and missing pages (`again` = 1 until that is noted). No school's or pupil's result is ever kept here, only counts.
CREATE TABLE necta_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  exam TEXT NOT NULL,
  address TEXT NOT NULL,
  home TEXT NOT NULL,
  state TEXT NOT NULL,
  active INTEGER UNIQUE CHECK (active = 1),
  note TEXT NOT NULL DEFAULT '',
  ask TEXT NOT NULL DEFAULT '' CHECK (ask IN ('', 'number', 'pages')),
  accepted INTEGER,
  again INTEGER NOT NULL DEFAULT 0,
  cleaned INTEGER NOT NULL DEFAULT 0,
  total INTEGER NOT NULL DEFAULT 0,
  done INTEGER NOT NULL DEFAULT 0,
  missing INTEGER NOT NULL DEFAULT 0,
  strange INTEGER NOT NULL DEFAULT 0,
  look1_at INTEGER,
  look1_total INTEGER,
  look2_at INTEGER,
  look2_total INTEGER,
  holder TEXT,
  beat INTEGER NOT NULL DEFAULT 0,
  faults INTEGER NOT NULL DEFAULT 0,
  wake INTEGER NOT NULL DEFAULT 0,
  silent INTEGER NOT NULL DEFAULT 0,
  job TEXT,
  result TEXT,
  job_tries INTEGER NOT NULL DEFAULT 0,
  created_by INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  ended_at INTEGER
);
CREATE TABLE necta_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id INTEGER NOT NULL,
  at INTEGER NOT NULL,
  state TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT ''
);
CREATE INDEX necta_events_run ON necta_events (run_id, id);
