-- Team members' older GitHub repos (#3).

-- The GitHub account a Devpost profile links to, lowercased login only ("https://github.com/Foo/bar" -> "foo").
ALTER TABLE devpost_users ADD COLUMN github_login TEXT;
UPDATE devpost_users SET github_login = lower(
  CASE WHEN instr(substr(github, 20), '/') > 0 THEN substr(substr(github, 20), 1, instr(substr(github, 20), '/') - 1)
       ELSE substr(github, 20) END)
WHERE github LIKE 'https://github.com/_%';

-- Each account's own repos (not forks), newest first, cached for everyone like devpost_users.
-- repos: JSON [{name, description, created_at}]. missing: no such user (or an organization).
CREATE TABLE github_users (
  login TEXT PRIMARY KEY,
  fetched_at TEXT NOT NULL,
  repos TEXT NOT NULL DEFAULT '[]',
  missing INTEGER NOT NULL DEFAULT 0
);

-- Every team is compared again, now with GitHub repos too.
UPDATE projects SET team_checked_at = NULL;
