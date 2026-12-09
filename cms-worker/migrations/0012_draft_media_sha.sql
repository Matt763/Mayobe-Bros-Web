-- Task 17: an upload looks for the same picture in other open drafts by its SHA-256 (one picture, one post).
CREATE INDEX draft_media_sha256 ON draft_media(sha256);
