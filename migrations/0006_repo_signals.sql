-- Repo signals GitHub records itself (creation date, fork, template) and huge early commits.
-- Additive only, so the code from before keeps working until the new code is live.

-- When GitHub says the repo was created. Can't be faked with commit dates. Compared with each check's own start.
ALTER TABLE projects ADD COLUMN repo_created_at TEXT;

-- The repo check now also reads repo facts and early commit sizes, so it has its own marker: every repo is
-- checked again under it. Stale when NULL or older than github_checked_at (the link was read again).
-- Replaces history_checked_at, which the code no longer reads.
ALTER TABLE projects ADD COLUMN repo_checked_at TEXT;
