-- Login and OTP update (2026-12-09, Plan 1b Task 2b). No live database existed before this migration, so nothing is
-- converted: recovery_codes.code_hash now holds HMAC-SHA-256(PEPPER, "rk:" + user id + ":" + backup OTP) and
-- invites.code_hash HMAC-SHA-256(PEPPER, "inv:" + invitation key); the columns themselves are unchanged.

-- The last time an email OTP was accepted on this device. A full sign-in asks for an email OTP when the device is new,
-- was removed, or this is NULL or older than 30 days.
ALTER TABLE devices ADD COLUMN email_ok_at INTEGER;

-- When the full sign-in (password + authenticator OTP, + email OTP when needed) that started the session happened.
-- The session ends 24 hours later (expires_at = full_at + 24 h).
ALTER TABLE sessions ADD COLUMN full_at INTEGER;
-- Wrong passwords given to unlock this session since its last right one; the 5th ends the session.
ALTER TABLE sessions ADD COLUMN unlock_fails INTEGER NOT NULL DEFAULT 0;

-- A sign-in challenge now starts after the password alone, at stage 'totp' (no email OTP yet: code_hash is '' and
-- sent_at is when it was made; it never changes, and no resend keeps the challenge open past sent_at + 20 minutes).
-- Once the authenticator OTP or a backup OTP was accepted (factor: 'totp' or 'backup')
-- it moves to stage 'email' when the device needs an email OTP. An invite acceptance starts at stage 'email'.
ALTER TABLE login_challenges ADD COLUMN stage TEXT NOT NULL DEFAULT 'email' CHECK (stage IN ('totp', 'email'));
ALTER TABLE login_challenges ADD COLUMN factor TEXT CHECK (factor IS NULL OR factor IN ('totp', 'backup'));

-- NIST SP 800-63B-4 3.2.2: consecutive failed second-step tries (authenticator OTP, backup OTP, email OTP) after the
-- right password, since the last full sign-in. At 100 the account is locked (otp_locked_at) until the owner clears it
-- (POST /v1/team/:id/unlock; for the owner, scripts/owner-invite.mjs --reset or --unlock). Only a full sign-in, the
-- owner's unlock or a reset sets otp_fails back to 0.
ALTER TABLE users ADD COLUMN otp_fails INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN otp_locked_at INTEGER;
