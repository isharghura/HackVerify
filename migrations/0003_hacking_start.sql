-- When hacking actually began, set by the organizer. Devpost only knows when submissions opened,
-- which can be a day later. NULL means "not confirmed yet": submissions-open time is used.
ALTER TABLE devpost_hackathons ADD COLUMN hacking_start TEXT;
