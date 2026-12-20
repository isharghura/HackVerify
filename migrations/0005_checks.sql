-- Anyone can run a check now. devpost_hackathons becomes a shared cache of what was scraped (one scrape serves
-- everyone checking the same hackathon), and each person's check lives here, visible only to its owner.
-- Additive only: the code from before this migration keeps working until the new code is live.

-- owner: 'li:<linkedin_id>' when signed in, 'v:<visitor id>' (a signed browser cookie) when not.
-- hacking_start: when this person says hacking began. NULL means Devpost's submissions-open time is used.
CREATE TABLE checks (
  id TEXT PRIMARY KEY,
  owner TEXT NOT NULL,
  hackathon TEXT NOT NULL REFERENCES devpost_hackathons (devpost_link) ON DELETE CASCADE,
  hacking_start TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (owner, hackathon)
);
CREATE INDEX checks_by_owner ON checks (owner, created_at);

-- Organizers approved under the old flow keep their hackathon, and the start time they confirmed.
INSERT INTO checks (id, owner, hackathon, hacking_start, created_at)
SELECT lower(hex(randomblob(16))), 'li:' || linkedin_id, devpost_link, hacking_start, created_at
FROM devpost_hackathons WHERE linkedin_id IS NOT NULL;

-- Repo history, shared by every check. The first commit's date is stored instead of a yes/no
-- "commits before the start", so each person's own start time is compared when their report loads.
-- The check is stale when history_checked_at is NULL or older than github_checked_at (the link was read again).
ALTER TABLE projects ADD COLUMN first_commit_at TEXT;
ALTER TABLE projects ADD COLUMN history_checked_at TEXT;

-- Abuse limits without accounts, e.g. new hackathons per IP per day. key never holds a raw IP, only a keyed hash.
CREATE TABLE rate_events (
  key TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX rate_events_by_key ON rate_events (key, created_at);
