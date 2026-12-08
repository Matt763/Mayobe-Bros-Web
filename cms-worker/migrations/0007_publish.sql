-- Publish: the git blob id of the post file a publish is about to commit, written just before the commit. When the
-- commit went through but the Worker stopped before marking the draft published, the next try sees that blob at the
-- head and only marks the draft published (no second commit).
ALTER TABLE drafts ADD COLUMN pending_blob TEXT;
