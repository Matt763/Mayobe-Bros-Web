-- Sign in: TOTP replay protection and doubling lockouts.

-- The last 30-second TOTP step that signed this user in. A code is accepted only for a later step, so a code seen
-- over someone's shoulder cannot be used again.
ALTER TABLE users ADD COLUMN totp_last_step INTEGER NOT NULL DEFAULT 0;

-- How many locks this key (account or network) has had; each lock lasts twice as long as the one before.
-- Forgotten a day after the key's last failure window or lock.
ALTER TABLE login_fails ADD COLUMN locks INTEGER NOT NULL DEFAULT 0;
