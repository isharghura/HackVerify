-- One row per Devpost project, instead of parallel JSON arrays on devpost_hackathons.
CREATE TABLE projects (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  hackathon TEXT NOT NULL REFERENCES devpost_hackathons (devpost_link) ON DELETE CASCADE,
  position INTEGER NOT NULL,           -- order in the Devpost gallery
  project_link TEXT NOT NULL,
  title TEXT,                          -- filled in once project pages are parsed for more than the GitHub link
  members TEXT NOT NULL DEFAULT '[]',  -- team members' Devpost usernames, same
  github_link TEXT,                    -- NULL: none found (or not looked up yet, see github_checked_at)
  github_checked_at TEXT,              -- NULL: project page not read yet
  commits_checked_at TEXT,             -- NULL: commit check not run yet
  scraped_at TEXT NOT NULL,            -- when the gallery last listed it
  UNIQUE (hackathon, project_link)
);
CREATE INDEX projects_by_hackathon ON projects (hackathon, position);

-- Anything found about a project. kind says what (e.g. 'commit_timing', 'repo_unavailable'),
-- strength how much weight a judge should give it ('strong', 'medium', 'weak', 'info'),
-- details holds the proof as JSON.
CREATE TABLE findings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  strength TEXT NOT NULL,
  details TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX findings_by_project ON findings (project_id);

-- Copy projects and GitHub links over. Commit checks are not copied: they re-run the next time the hackathon is opened.
INSERT OR IGNORE INTO projects (hackathon, position, project_link, github_link, github_checked_at, scraped_at)
SELECT
  h.devpost_link,
  p.key,
  p.value,
  CASE WHEN json_extract(h.github_links, '$[' || p.key || ']') = 'no GitHub link found' THEN NULL
       ELSE json_extract(h.github_links, '$[' || p.key || ']') END,
  CASE WHEN json_extract(h.github_links, '$[' || p.key || ']') IS NULL THEN NULL
       ELSE COALESCE(h.last_scraped_at, h.created_at) END,
  COALESCE(h.last_scraped_at, h.created_at)
FROM devpost_hackathons h, json_each(h.project_links) p
WHERE json_valid(h.project_links) AND json_valid(h.github_links) AND p.type = 'text';

ALTER TABLE devpost_hackathons DROP COLUMN project_links;
ALTER TABLE devpost_hackathons DROP COLUMN github_links;
ALTER TABLE devpost_hackathons DROP COLUMN commit_validity_status;
