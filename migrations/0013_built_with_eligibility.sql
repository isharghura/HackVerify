-- Sponsor tech and eligibility checks (#57). Additive only.

-- From each project page: its "Built with" tags and its "Try it out" links other than GitHub, as JSON arrays.
-- NULL: the page was read before these were kept (they appear once the hackathon is refreshed).
ALTER TABLE projects ADD COLUMN built_with TEXT;
ALTER TABLE projects ADD COLUMN demo_links TEXT;

-- The most people a team may have, set by whoever runs the check (Devpost doesn't say). NULL: not set.
ALTER TABLE checks ADD COLUMN max_team_size INTEGER;
