-- Team members' older Devpost projects. Additive only, so the code from before keeps working until the new code is live.

-- More from each project page (read in the GitHub-link step): projects.title and projects.members (0004) are filled in now.
ALTER TABLE projects ADD COLUMN tagline TEXT;
ALTER TABLE projects ADD COLUMN video_id TEXT;         -- 'youtube:<id>' or 'vimeo:<id>'
-- NULL: the page hasn't been read for title / team / video yet (pages read before this migration are read again).
ALTER TABLE projects ADD COLUMN page_read_at TEXT;
-- NULL or older than page_read_at: team members' older projects not compared yet.
ALTER TABLE projects ADD COLUMN team_checked_at TEXT;

-- A Devpost member's portfolio, shared by every hackathon (one fetch per person, refreshed after a while).
-- projects: [{ id, url, name, tagline, event, event_url }], id being Devpost's software id (bigger = made later).
CREATE TABLE devpost_users (
  username TEXT PRIMARY KEY,
  fetched_at TEXT NOT NULL,
  github TEXT,                         -- GitHub profile linked on the portfolio, for the next signal
  projects TEXT NOT NULL DEFAULT '[]',
  missing INTEGER NOT NULL DEFAULT 0   -- 1: the profile doesn't exist (any more)
);

-- Older projects opened to compare in detail (only ones whose name or tagline matched), shared too.
CREATE TABLE devpost_software (
  url TEXT PRIMARY KEY,
  fetched_at TEXT NOT NULL,
  github_link TEXT,
  video_id TEXT
);
