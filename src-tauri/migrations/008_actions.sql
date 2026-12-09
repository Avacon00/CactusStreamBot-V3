-- Actions (automation builder): trigger -> conditions -> steps. Trigger, conditions and steps are validated
-- JSON documents; they are never queried one by one, so they stay in JSON columns.
CREATE TABLE IF NOT EXISTS actions (
  id               TEXT PRIMARY KEY,
  name             TEXT NOT NULL,
  enabled          INTEGER NOT NULL DEFAULT 1,
  trigger_json     TEXT NOT NULL,
  conditions_json  TEXT NOT NULL,
  steps_json       TEXT NOT NULL,
  run_count        INTEGER NOT NULL DEFAULT 0,
  last_run_at_ms   INTEGER,
  created_at_ms    INTEGER NOT NULL,
  updated_at_ms    INTEGER NOT NULL
);

-- Named counters for actions ({counter:name} in texts). A counter that was never used reads as 0.
CREATE TABLE IF NOT EXISTS counters (
  name          TEXT PRIMARY KEY,
  value         INTEGER NOT NULL DEFAULT 0,
  updated_at_ms INTEGER NOT NULL
);
