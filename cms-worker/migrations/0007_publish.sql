-- Publish: the aliases of every post file, cached by the file's git blob id (a blob never changes, so a row is never
-- stale). Publish reads only the post files whose blob id is not here yet, many per GitHub query.
CREATE TABLE post_aliases (
  oid          TEXT PRIMARY KEY,   -- git blob sha of content/posts/<slug>.md
  aliases_json TEXT NOT NULL       -- JSON list of the slugs in its "aliases:" (often [])
);
