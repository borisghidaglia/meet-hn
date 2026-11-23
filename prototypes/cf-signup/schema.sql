DROP TABLE IF EXISTS users;
DROP TABLE IF EXISTS cities;
CREATE TABLE cities (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  full_name TEXT,
  country TEXT,
  country_code TEXT,
  hackers INTEGER NOT NULL DEFAULT 0,
  lat REAL,
  lon REAL,
  bbox TEXT,
  place_type TEXT,
  community_links TEXT,
  created_at INTEGER
);
CREATE TABLE users (
  username TEXT PRIMARY KEY,
  city_id TEXT NOT NULL,
  about TEXT NOT NULL,
  socials TEXT NOT NULL DEFAULT '[]', -- parsed once, at sign-up
  tags TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER,
  updated_at INTEGER
);
CREATE INDEX users_city ON users (city_id, updated_at);
-- Pages (and '__map__', the map file) whose files may not match D1 yet: set in
-- the same transaction as the save, cleared once the files are written.
DROP TABLE IF EXISTS dirty_pages;
CREATE TABLE dirty_pages (
  city_id TEXT PRIMARY KEY,
  marked_at INTEGER NOT NULL
);
