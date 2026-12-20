-- A judge's answer to "was this disclosed?" for one finding, private to their check (#56).
-- finding: a stable key for the finding (its kind plus what it points at, e.g. 'code_match_older:owner/repo'),
-- since findings rows are replaced each time a hackathon is checked again. project_link likewise outlives projects rows.
-- answer: 'yes' (the team disclosed it) or 'no'.
CREATE TABLE reviews (
  check_id TEXT NOT NULL REFERENCES checks (id) ON DELETE CASCADE,
  project_link TEXT NOT NULL,
  finding TEXT NOT NULL,
  answer TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (check_id, project_link, finding)
);
