-- Which websites a person works on (owner's rule 2026-12-23): the owner gives each admin and publisher one website, several,
-- or all of them. NULL means every website (so everyone who was here before keeps what they had); otherwise a JSON list of
-- site ids, for example ["wildlife"]. The owner's own row is never read for this: the owner always has every website.
-- The list is checked by the Worker on every content request (src/sites.js); the app only hides what the server refuses.
ALTER TABLE users ADD COLUMN sites TEXT;
