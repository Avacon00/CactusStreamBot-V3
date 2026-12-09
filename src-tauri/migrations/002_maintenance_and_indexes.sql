-- CactusStreamBot V3 — Migration 2: Integrität, Indizes & Runtime-Wartung.
-- Bestehende Migration 001_initial.sql wird nie editiert (CONVENTIONS §4.6).

-- Doppelte reward_id-Einträge bereinigen (neueste Zeile nach created_at_ms / rowid behalten),
-- bevor der eindeutige Index angelegt wird.
DELETE FROM reward_mappings
WHERE rowid NOT IN (
  SELECT MAX(rowid)
  FROM reward_mappings
  GROUP BY reward_id
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_reward_mappings_reward_id
  ON reward_mappings(reward_id);

CREATE INDEX IF NOT EXISTS idx_prediction_outcomes_prediction
  ON prediction_outcomes(prediction_id);

CREATE INDEX IF NOT EXISTS idx_events_at_ms
  ON events(at_ms);

CREATE INDEX IF NOT EXISTS idx_tts_history_queued_at_ms
  ON tts_history(queued_at_ms);

-- Ephemere EventSub-Message-ID-Deduplizierung (24h Retention über Wartungsdienst).
CREATE TABLE IF NOT EXISTS eventsub_seen (
  message_id TEXT PRIMARY KEY,
  seen_at_ms INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_eventsub_seen_at_ms
  ON eventsub_seen(seen_at_ms);
