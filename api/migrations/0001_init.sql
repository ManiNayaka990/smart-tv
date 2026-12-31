CREATE TABLE users(id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, hash TEXT NOT NULL, salt TEXT NOT NULL,
 role TEXT NOT NULL DEFAULT 'user' CHECK(role IN('user','admin')), disabled INT NOT NULL DEFAULT 0, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE sessions(token TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users ON DELETE CASCADE, expires INT NOT NULL);
CREATE TABLE categories(id TEXT PRIMARY KEY, name TEXT UNIQUE NOT NULL, description TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE movies(id TEXT PRIMARY KEY, title TEXT NOT NULL, description TEXT, thumb_key TEXT, thumb_size INT DEFAULT 0,
 storage_key TEXT UNIQUE NOT NULL, file_size INT NOT NULL, duration INT, category_id TEXT REFERENCES categories ON DELETE SET NULL,
 release_year INT, language TEXT, is_published INT NOT NULL DEFAULT 0, created_at TEXT DEFAULT CURRENT_TIMESTAMP, updated_at TEXT);
CREATE TABLE upload_reservations(id TEXT PRIMARY KEY, title TEXT NOT NULL, storage_key TEXT NOT NULL, file_size INT NOT NULL,
 upload_id TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE live_streams(id TEXT PRIMARY KEY, title TEXT NOT NULL, description TEXT, thumbnail_url TEXT, stream_url TEXT NOT NULL,
 stream_type TEXT NOT NULL CHECK(stream_type IN('hls','dash','direct','external')), category_id TEXT REFERENCES categories ON DELETE SET NULL,
 event_name TEXT, tournament TEXT, team_1 TEXT, team_2 TEXT, scheduled_start TEXT,
 status TEXT NOT NULL DEFAULT 'upcoming' CHECK(status IN('upcoming','live','ended')), is_active INT NOT NULL DEFAULT 1, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE watch_history(user_id TEXT REFERENCES users ON DELETE CASCADE, movie_id TEXT REFERENCES movies ON DELETE CASCADE,
 position INT NOT NULL, last_watched_at TEXT DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY(user_id,movie_id));
CREATE TABLE app_settings(setting_key TEXT PRIMARY KEY, setting_value TEXT, updated_at TEXT);
CREATE INDEX movies_browse ON movies(is_published,created_at DESC);
CREATE INDEX movies_cat ON movies(category_id);
CREATE INDEX live_status ON live_streams(is_active,status);
