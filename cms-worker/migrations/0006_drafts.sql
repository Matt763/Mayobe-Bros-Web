-- Drafts: at most one open draft per live post, and quick lookups of draft pictures by name.

-- An open draft is status 'draft'. Two people starting a draft of the same live post at the same moment cannot both win.
CREATE UNIQUE INDEX drafts_one_open_per_live ON drafts(live_slug) WHERE live_slug IS NOT NULL AND status = 'draft';

-- "Is this picture name already used by another draft?" (one picture never goes on two posts).
CREATE INDEX draft_media_name ON draft_media(name);

-- Two open drafts never hold the same slug (a new draft may also not take a live post's slug; that is checked in code).
CREATE UNIQUE INDEX drafts_open_slug ON drafts(slug) WHERE status = 'draft' AND slug != '';
