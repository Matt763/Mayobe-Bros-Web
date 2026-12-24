-- Several websites behind one sign-in (2026-12-23): drafts of every website EXCEPT the first one.
-- The first website (Mayobe Bros) keeps its own tables (drafts, draft_versions, draft_media) exactly as they are, so nothing about
-- it changes. Every other website's drafts are here, each row with the id of its website (`site`, from the Worker's own list of
-- sites, never from a request). Every statement that reads or writes these tables names the site, so a draft of one website is
-- never listed, read, saved or published under another (src/wildlife.js).
-- Every statement is IF NOT EXISTS, so the file can be applied again without harm.
CREATE TABLE IF NOT EXISTS site_drafts (
  id         TEXT    PRIMARY KEY,
  site       TEXT    NOT NULL,                -- the website's id (src/sites.js)
  slug       TEXT    NOT NULL DEFAULT '',
  author_id  INTEGER NOT NULL REFERENCES users(id),
  data_json  TEXT    NOT NULL DEFAULT '{}',   -- the article's facts as the app edits them
  body       TEXT    NOT NULL DEFAULT '',
  base_blob  TEXT,                            -- git blob id of the live body the draft started from
  live_slug  TEXT,                            -- slug of the published article this draft edits (NULL for a new one)
  status     TEXT    NOT NULL DEFAULT 'draft',-- draft | publishing | published
  rev        INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL,
  client_key TEXT,                            -- a new article's request key (a create sent twice makes one draft)
  commit_oid TEXT                             -- the commit that published it
);
CREATE INDEX IF NOT EXISTS site_drafts_site ON site_drafts(site, status, updated_at);
CREATE INDEX IF NOT EXISTS site_drafts_author ON site_drafts(author_id);
CREATE UNIQUE INDEX IF NOT EXISTS site_drafts_one_open_per_live ON site_drafts(site, live_slug) WHERE live_slug IS NOT NULL AND status = 'draft';
CREATE UNIQUE INDEX IF NOT EXISTS site_drafts_open_slug ON site_drafts(site, slug) WHERE status = 'draft' AND slug != '';
CREATE UNIQUE INDEX IF NOT EXISTS site_drafts_client_key ON site_drafts(site, author_id, client_key) WHERE client_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS site_draft_versions (
  draft_id  TEXT    NOT NULL REFERENCES site_drafts(id) ON DELETE CASCADE,
  n         INTEGER NOT NULL,
  data_json TEXT    NOT NULL,
  body      TEXT    NOT NULL,
  saved_at  INTEGER NOT NULL,
  saved_by  INTEGER REFERENCES users(id),
  PRIMARY KEY (draft_id, n)
);
