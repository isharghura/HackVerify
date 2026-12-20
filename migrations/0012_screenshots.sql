-- Screenshots, to compare a project with a team member's older Devpost project (#3). Additive only.

-- The project's screenshots: original files on Devpost's CDN, as a JSON array. NULL: the page was read before this.
ALTER TABLE projects ADD COLUMN photos TEXT;
-- The same for older projects that were opened. NULL: opened before this, so it's opened again when needed.
ALTER TABLE devpost_software ADD COLUMN photos TEXT;

-- What each screenshot's file is, shared by everyone: the CDN's ETag, which for these files is the MD5 of the bytes,
-- so the same image uploaded twice has the same etag under two URLs. Read with HEAD, nothing is downloaded.
-- A screenshot's URL never changes what it points at, so this is kept. etag '' means the file is gone.
CREATE TABLE devpost_photos (
  url TEXT PRIMARY KEY,
  etag TEXT NOT NULL,
  fetched_at TEXT NOT NULL
);
