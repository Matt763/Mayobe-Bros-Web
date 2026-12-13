-- Stats (Task B1 fix round 1): who a published post belongs to, by user id. Set once, when a draft is published
-- (src/publish.js), from the user the post's author resolved to at that moment; NULL when the author is no team member.
-- The stats routes give a publisher the numbers of a post only when its newest published draft carries their id
-- (src/stats/scope.js); the name is kept for display only, never to decide access. Existing rows stay NULL (no
-- backfill): posts published before this column existed are in no publisher's scope.
ALTER TABLE drafts ADD COLUMN published_author_id INTEGER REFERENCES users(id);
ALTER TABLE drafts ADD COLUMN published_author TEXT;
