-- Users who signed in with LinkedIn. LinkedIn tokens are never stored.
CREATE TABLE users (
  linkedin_id TEXT PRIMARY KEY,
  full_name TEXT,
  email TEXT,
  picture TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- Organizers asking to be verified for a hackathon.
CREATE TABLE interested_organizers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  linkedin_id TEXT NOT NULL,
  devpost TEXT NOT NULL,
  website TEXT NOT NULL,
  email TEXT,
  name TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (linkedin_id, devpost)
);

-- A row here means the organizer (linkedin_id) is approved for that hackathon.
-- The JSON array columns line up by index: project i, its GitHub link, its commit check.
CREATE TABLE devpost_hackathons (
  devpost_link TEXT PRIMARY KEY,
  linkedin_id TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  last_scraped_at TEXT,
  datesandtimes TEXT NOT NULL DEFAULT '[]',
  project_links TEXT NOT NULL DEFAULT '[]',
  github_links TEXT NOT NULL DEFAULT '[]',
  commit_validity_status TEXT NOT NULL DEFAULT '[]'
);
CREATE INDEX devpost_hackathons_owner ON devpost_hackathons (linkedin_id);

CREATE TABLE rate_limits (
  client_id TEXT NOT NULL,
  endpoint TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (client_id, endpoint)
);
