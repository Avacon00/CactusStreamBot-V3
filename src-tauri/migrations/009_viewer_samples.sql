-- Viewer counts sampled while a stream session is running (at most one per minute). They feed the statistics page
-- (peak, average, curve per stream). Older sessions have no samples: they were never measured.
CREATE TABLE IF NOT EXISTS viewer_samples (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL REFERENCES session_recap(session_id) ON DELETE CASCADE,
  at_ms      INTEGER NOT NULL,
  viewers    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_viewer_samples_session ON viewer_samples(session_id, at_ms);
