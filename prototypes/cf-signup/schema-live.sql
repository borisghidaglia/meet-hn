-- The sign-up as live does it (src/live.ts): pages and redirects as the live
-- table's CITY and REDIRECT items, users as before, suspects for Boris.
DROP TABLE IF EXISTS users;
DROP TABLE IF EXISTS pages;
DROP TABLE IF EXISTS redirects;
DROP TABLE IF EXISTS suspects;
DROP TABLE IF EXISTS dirty_pages;
CREATE TABLE pages (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  full_name TEXT,
  country TEXT,
  country_code TEXT,
  state TEXT,
  hackers INTEGER NOT NULL DEFAULT 0,
  lat REAL,
  lon REAL,
  bbox TEXT,
  place_type TEXT,
  wikidata TEXT,
  community_links TEXT,
  created_at INTEGER
);
CREATE TABLE redirects (
  id TEXT PRIMARY KEY,
  to_id TEXT NOT NULL,
  reason TEXT,
  created_at INTEGER
);
CREATE TABLE suspects (
  id TEXT PRIMARY KEY,
  pick_id TEXT NOT NULL,
  page_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  username TEXT NOT NULL,
  created_at INTEGER
);
CREATE TABLE users (
  username TEXT PRIMARY KEY,
  city_id TEXT NOT NULL,
  about TEXT NOT NULL,
  socials TEXT NOT NULL DEFAULT '[]',
  tags TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER,
  updated_at INTEGER
);
CREATE INDEX users_city ON users (city_id, updated_at);
CREATE TABLE dirty_pages (
  city_id TEXT PRIMARY KEY,
  marked_at INTEGER NOT NULL
);
