-- The sign-up as live does it (src/live.ts): pages and redirects as the live
-- table's CITY and REDIRECT items, users as before, suspects for Boris.
DROP TABLE IF EXISTS users;
DROP TABLE IF EXISTS pages;
DROP TABLE IF EXISTS redirects;
DROP TABLE IF EXISTS suspects;
DROP TABLE IF EXISTS dirty_pages;
DROP TABLE IF EXISTS map_added;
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
  created_at INTEGER,
  zoom INTEGER -- the map preview's zoom (placeZoom), kept up to date by the sign-up
);
-- What the sign-up looks up instead of reading every page (src/live.ts).
CREATE INDEX pages_wikidata ON pages (wikidata);
CREATE INDEX pages_country ON pages (lower(country_code));
CREATE INDEX pages_lat ON pages (lat, lon);
CREATE TABLE redirects (
  id TEXT PRIMARY KEY,
  to_id TEXT NOT NULL,
  reason TEXT,
  created_at INTEGER
);
CREATE INDEX redirects_to ON redirects (to_id);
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
-- The places created since the map's base file was built (map/counts.json "added").
CREATE TABLE map_added (
  id TEXT PRIMARY KEY,
  seq INTEGER NOT NULL
);
CREATE TABLE dirty_pages (
  city_id TEXT PRIMARY KEY,
  marked_at INTEGER NOT NULL
);
