-- 001: the first schema for Study Groups.
-- Many-to-many links: memberships (users <-> groups), group_topics (groups <-> topics),
-- user_topics (users <-> topics). Never edit this file once it has run; add 002_... instead.

CREATE TABLE users (
  id            BIGSERIAL PRIMARY KEY,
  email         TEXT        NOT NULL,
  display_name  TEXT        NOT NULL CHECK (length(display_name) BETWEEN 1 AND 80),
  password_hash TEXT,                       -- NULL for accounts that only sign in with a provider
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX users_email_lower_key ON users (lower(email));

-- One row per provider account linked to a user (Google, ...).
CREATE TABLE identities (
  id         BIGSERIAL PRIMARY KEY,
  user_id    BIGINT      NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  provider   TEXT        NOT NULL,
  subject    TEXT        NOT NULL,          -- the provider's stable id for the person
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (provider, subject)
);

-- Server-side sessions. Only a hash of the cookie token is stored.
CREATE TABLE auth_sessions (
  token_hash TEXT        PRIMARY KEY,
  user_id    BIGINT      NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX auth_sessions_user_idx ON auth_sessions (user_id);

CREATE TABLE groups (
  id          BIGSERIAL PRIMARY KEY,
  owner_id    BIGINT      NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  title       TEXT        NOT NULL CHECK (length(title) BETWEEN 3 AND 100),
  description TEXT        NOT NULL DEFAULT '' CHECK (length(description) <= 1000),
  capacity    INTEGER     NOT NULL CHECK (capacity BETWEEN 2 AND 50),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE topics (
  id   BIGSERIAL PRIMARY KEY,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 40)
);
CREATE UNIQUE INDEX topics_name_lower_key ON topics (lower(name));

-- Users <-> groups, many-to-many. Deleting a group or a user removes the link rows.
CREATE TABLE memberships (
  group_id  BIGINT      NOT NULL REFERENCES groups (id) ON DELETE CASCADE,
  user_id   BIGINT      NOT NULL REFERENCES users (id)  ON DELETE CASCADE,
  role      TEXT        NOT NULL CHECK (role IN ('owner', 'member')),
  joined_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (group_id, user_id)
);
CREATE INDEX memberships_user_idx ON memberships (user_id);

-- Groups <-> topics, many-to-many.
CREATE TABLE group_topics (
  group_id BIGINT NOT NULL REFERENCES groups (id) ON DELETE CASCADE,
  topic_id BIGINT NOT NULL REFERENCES topics (id) ON DELETE CASCADE,
  PRIMARY KEY (group_id, topic_id)
);
CREATE INDEX group_topics_topic_idx ON group_topics (topic_id);

-- Users <-> topics: what a student wants to study. Input for the suggestions.
CREATE TABLE user_topics (
  user_id  BIGINT NOT NULL REFERENCES users (id)  ON DELETE CASCADE,
  topic_id BIGINT NOT NULL REFERENCES topics (id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, topic_id)
);
