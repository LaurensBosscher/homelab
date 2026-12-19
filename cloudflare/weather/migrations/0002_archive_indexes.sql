DROP INDEX IF EXISTS events_seq;
CREATE INDEX IF NOT EXISTS events_visibility_received ON events (visibility, received_at);
