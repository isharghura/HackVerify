-- The hackathon an opened older project was submitted to, from its page (portfolio cards only name it for winners).
ALTER TABLE devpost_software ADD COLUMN event TEXT;
ALTER TABLE devpost_software ADD COLUMN event_url TEXT;
