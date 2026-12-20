-- Code comparison runs (#55). One hackathon's run is shared by everyone checking it, like its projects.
-- The job runs in GitHub Actions; status goes queued -> running -> done or failed.
CREATE TABLE similarity_runs (
  id TEXT PRIMARY KEY,
  hackathon TEXT NOT NULL REFERENCES devpost_hackathons(devpost_link) ON DELETE CASCADE,
  status TEXT NOT NULL,
  -- Older repos are read as they were at this time (2 days before the start of the check that asked).
  snapshot_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  finished_at TEXT,
  done INTEGER NOT NULL DEFAULT 0,
  total INTEGER NOT NULL DEFAULT 0,
  stats TEXT,
  error TEXT
);
CREATE INDEX similarity_runs_hackathon ON similarity_runs (hackathon, created_at);
