-- The Android app's notices while it is locked (src/notices.js). A key that can only ask "is there anything new?" stands on the session it was
-- made in: whatever ends the session (signing out, the 24 hours, a removed device, a reset) ends the key with the same row. Only its SHA-256.
ALTER TABLE sessions ADD COLUMN notice_hash TEXT;
CREATE UNIQUE INDEX sessions_notice ON sessions (notice_hash) WHERE notice_hash IS NOT NULL;
