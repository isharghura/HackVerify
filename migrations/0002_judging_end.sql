-- End of judging from Devpost's dates page (NULL if the hackathon didn't set one; then 48 hours after the deadline is used).
ALTER TABLE devpost_hackathons ADD COLUMN judging_end TEXT;

-- The commit check now has reasons instead of true/false, so old results are cleared and re-run on next view.
UPDATE devpost_hackathons SET commit_validity_status = '[]';
