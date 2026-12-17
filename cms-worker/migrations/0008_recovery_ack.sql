-- Recovery codes confirmed as saved. 0 only between turning TOTP on for the first time and "I saved them" in the app
-- (POST /v1/setup/recovery-ack); while it is 0 the setup gate stays closed for roles that need TOTP, and the app may
-- ask for new codes (POST /v1/setup/recovery-regenerate) when the first ones were lost (the app closed).
-- Every existing user counts as acknowledged (DEFAULT 1): someone who already had TOTP on saw their codes.
ALTER TABLE users ADD COLUMN recovery_acked INTEGER NOT NULL DEFAULT 1;
