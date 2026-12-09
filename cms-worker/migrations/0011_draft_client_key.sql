-- A new post's request key (Task 16): the app makes one per new post and sends it with the create, so a create whose
-- answer was lost and is sent again returns the same draft instead of making a second one. Per author.
ALTER TABLE drafts ADD COLUMN client_key TEXT;
CREATE UNIQUE INDEX drafts_client_key ON drafts(author_id, client_key) WHERE client_key IS NOT NULL;
