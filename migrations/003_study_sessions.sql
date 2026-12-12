-- Study sessions: the owner of a group plans when and where it meets; members see what is next.
-- A session belongs to one group and goes when the group goes.
CREATE TABLE study_sessions (
  id               BIGSERIAL   PRIMARY KEY,
  group_id         BIGINT      NOT NULL REFERENCES groups (id) ON DELETE CASCADE,
  starts_at        TIMESTAMPTZ NOT NULL,
  duration_minutes INTEGER     NOT NULL CHECK (duration_minutes BETWEEN 15 AND 480),
  location         TEXT        NOT NULL CHECK (length(location) BETWEEN 1 AND 200),
  note             TEXT        NOT NULL DEFAULT '' CHECK (length(note) <= 300),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX study_sessions_group_starts_idx ON study_sessions (group_id, starts_at);
