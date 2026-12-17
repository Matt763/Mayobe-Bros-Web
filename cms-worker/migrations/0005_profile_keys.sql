-- Review fixes for phone codes and the profile.

-- When the pending TOTP secret was made: it can be confirmed for 15 minutes only.
ALTER TABLE users ADD COLUMN totp_pending_at INTEGER;

-- The profile name as compared for uniqueness: NFKC, whitespace runs collapsed, trimmed, lower case. Unique, so two
-- look-alike names saved at the same moment cannot both win.
ALTER TABLE users ADD COLUMN name_key TEXT;
CREATE UNIQUE INDEX users_name_key ON users(name_key) WHERE name_key IS NOT NULL;
