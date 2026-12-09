-- Chat quotes (!quote): numbered, never renumbered, so "!quote 7" keeps pointing at the same line.
CREATE TABLE IF NOT EXISTS quotes (
  id            TEXT PRIMARY KEY,
  number        INTEGER NOT NULL UNIQUE,
  text          TEXT NOT NULL,
  added_by      TEXT NOT NULL DEFAULT '',
  game          TEXT NOT NULL DEFAULT '',
  created_at_ms INTEGER NOT NULL
);
