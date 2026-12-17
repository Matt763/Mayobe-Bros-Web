-- Phone codes and the author profile.

-- A new TOTP secret, sealed with TOTP_KEY, waiting for its first code. The active secret (totp_enc) is replaced only
-- when this one is confirmed; starting again replaces the pending one.
ALTER TABLE users ADD COLUMN totp_pending TEXT;

-- The author slug from the profile (also inside profile_json). Unique, so two people can never save the same one.
ALTER TABLE users ADD COLUMN slug TEXT;
CREATE UNIQUE INDEX users_slug ON users(slug) WHERE slug IS NOT NULL;

-- The site author (site.config.json "authors") this user is, set on the first profile save when the author's email,
-- or else name, matches. Its name and slug are not "taken" for this user. One user per site author.
ALTER TABLE users ADD COLUMN author_slug TEXT;
CREATE UNIQUE INDEX users_author_slug ON users(author_slug) WHERE author_slug IS NOT NULL;
