CREATE TABLE user_state (
  user_id TEXT NOT NULL PRIMARY KEY,
  last_activity INTEGER
);

CREATE TABLE users (
  id TEXT NOT NULL PRIMARY KEY REFERENCES user_state(user_id)
    CHECK (id <> '@single'),
  display_name TEXT NOT NULL DEFAULT '',
  salt TEXT NOT NULL,
  hash TEXT NOT NULL,
  enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE web_sessions (
  id_hash TEXT NOT NULL PRIMARY KEY,
  user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
  token TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  rolling INTEGER NOT NULL CHECK (rolling IN (0, 1))
);

CREATE TABLE settings (
  key TEXT NOT NULL PRIMARY KEY,
  value_json TEXT NOT NULL
);

CREATE TABLE metadata (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  users_initialized INTEGER NOT NULL CHECK (users_initialized IN (0, 1)),
  saved_mode TEXT CHECK (saved_mode IN ('single', 'multi'))
);

CREATE TABLE groups (
  user_id TEXT NOT NULL REFERENCES user_state(user_id),
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  sort_order INTEGER NOT NULL,
  never_expire INTEGER NOT NULL DEFAULT 0 CHECK (never_expire IN (0, 1)),
  PRIMARY KEY (user_id, id)
);

CREATE TABLE messages (
  seq INTEGER PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES user_state(user_id),
  id TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('text', 'image', 'file')),
  content TEXT NOT NULL,
  remark TEXT NOT NULL DEFAULT '',
  favorite INTEGER NOT NULL DEFAULT 0 CHECK (favorite IN (0, 1)),
  group_id TEXT,
  timestamp INTEGER NOT NULL,
  collection_id TEXT,
  collection_name TEXT,
  uploader_name TEXT,
  UNIQUE (user_id, id),
  FOREIGN KEY (user_id, group_id) REFERENCES groups(user_id, id)
);

CREATE TABLE shares (
  id TEXT NOT NULL PRIMARY KEY,
  user_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  password TEXT,
  created_by TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER,
  view_count INTEGER NOT NULL DEFAULT 0,
  FOREIGN KEY (user_id, message_id)
    REFERENCES messages(user_id, id) ON DELETE CASCADE
);

CREATE TABLE collections (
  id TEXT NOT NULL PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES user_state(user_id),
  group_id TEXT,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  password TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  expires_hours INTEGER NOT NULL,
  max_files INTEGER NOT NULL CHECK (max_files > 0),
  max_size_mib INTEGER NOT NULL CHECK (max_size_mib > 0),
  closed_at INTEGER,
  close_reason TEXT,
  UNIQUE (user_id, id)
);

CREATE TABLE collection_usage (
  user_id TEXT NOT NULL,
  collection_id TEXT NOT NULL,
  file_count INTEGER NOT NULL CHECK (file_count >= 0),
  total_bytes INTEGER NOT NULL CHECK (total_bytes >= 0),
  last_upload_at INTEGER NOT NULL CHECK (last_upload_at >= 0),
  PRIMARY KEY (user_id, collection_id),
  FOREIGN KEY (user_id, collection_id)
    REFERENCES collections(user_id, id) ON DELETE CASCADE
);

CREATE INDEX idx_messages_user_seq ON messages(user_id, seq DESC);
CREATE INDEX idx_messages_group_seq ON messages(user_id, group_id, seq DESC);
CREATE INDEX idx_messages_favorite_seq ON messages(user_id, seq DESC)
  WHERE favorite = 1;
CREATE INDEX idx_messages_expiration ON messages(timestamp, user_id)
  WHERE favorite = 0;
CREATE INDEX idx_messages_collection_seq ON messages(user_id, collection_id, seq DESC)
  WHERE collection_id IS NOT NULL;
CREATE INDEX idx_shares_message ON shares(user_id, message_id);
CREATE INDEX idx_shares_user_created ON shares(user_id, created_at DESC);
CREATE INDEX idx_collections_user_created ON collections(user_id, created_at DESC);
CREATE INDEX idx_web_sessions_user ON web_sessions(user_id);
CREATE INDEX idx_web_sessions_expiry ON web_sessions(expires_at);

CREATE TRIGGER revoke_web_sessions AFTER UPDATE OF hash, enabled ON users
WHEN NEW.hash <> OLD.hash OR NEW.enabled = 0
BEGIN
  DELETE FROM web_sessions WHERE user_id = NEW.id;
END;
