-- CactusStreamBot V3 — initiales Schema (Migration 1, plugin-sql `add_migrations`).
-- Abgeleitet aus packages/contracts (Command/CommandWithTimer, Sound, RewardMapping,
-- SongRequest, SessionRecap(+Events), Loyalty, Giveaway, Poll, Prediction, TtsJob,
-- ModLogEntry, EncryptedSecret, SecurityStatus). Boolesche Werte als INTEGER 0/1,
-- IDs als TEXT (UUID v4), Zeitstempel als Epoch-Millisekunden (INTEGER),
-- zusammengesetzte Werte als JSON-TEXT (Komposition in den Repositories).

-- Einstellungen: nur registrierte Keys (SETTINGS_KEYS, §10) — Wert JSON-kodiert.
CREATE TABLE IF NOT EXISTS settings (
  key         TEXT PRIMARY KEY,
  value       TEXT NOT NULL,
  updated_at_ms INTEGER NOT NULL
);

-- Dashboard-Layout (DashboardWidget[]: id/kind/x/y/w/h/config).
CREATE TABLE IF NOT EXISTS dashboard_layout (
  id     TEXT PRIMARY KEY,
  kind   TEXT NOT NULL,
  x      INTEGER NOT NULL DEFAULT 0,
  y      INTEGER NOT NULL DEFAULT 0,
  w      INTEGER NOT NULL DEFAULT 1,
  h      INTEGER NOT NULL DEFAULT 1,
  config TEXT
);

-- Befehle inkl. Timer-Felder (CommandWithTimer, §12).
-- count zählt nur COMMITTETE Versendungen; timer_last_run_at ist der Epoch-ms
-- des letzten committierten Laufs (nie des Versuchs).
CREATE TABLE IF NOT EXISTS commands (
  id                          TEXT PRIMARY KEY,
  name                        TEXT NOT NULL UNIQUE,
  response                    TEXT NOT NULL DEFAULT '',
  count                       INTEGER NOT NULL DEFAULT 0,
  enabled                     INTEGER NOT NULL DEFAULT 1,
  user_level                  TEXT NOT NULL DEFAULT 'everyone',
  cooldown_seconds            INTEGER,
  origin                      TEXT NOT NULL DEFAULT 'custom',
  created_at_ms               INTEGER,
  updated_at_ms               INTEGER,
  timer_enabled               INTEGER NOT NULL DEFAULT 0,
  timer_interval_minutes      INTEGER NOT NULL DEFAULT 30,
  timer_initial_delay_minutes INTEGER NOT NULL DEFAULT 0,
  timer_min_chat_messages     INTEGER NOT NULL DEFAULT 0,
  timer_only_when_live        INTEGER NOT NULL DEFAULT 0,
  timer_random_delay_minutes  INTEGER NOT NULL DEFAULT 0,
  timer_last_run_at           INTEGER
);

-- Aliase erben die Policy des Hauptbefehls (§12).
CREATE TABLE IF NOT EXISTS command_aliases (
  id         TEXT PRIMARY KEY,
  alias      TEXT NOT NULL UNIQUE,
  command_id TEXT NOT NULL REFERENCES commands(id) ON DELETE CASCADE
);

-- Soundboard (§13/§16): Pfad existiert nicht mehr → Wiedergabe MUSS scheitern.
CREATE TABLE IF NOT EXISTS sounds (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL,
  path          TEXT NOT NULL,
  volume        REAL NOT NULL DEFAULT 1.0,
  enabled       INTEGER NOT NULL DEFAULT 1,
  created_at_ms INTEGER NOT NULL
);

-- Kanalpunkte-Reward-Zuordnungen (§13): Reward ≠ Chatrolle (getrennte Wege).
CREATE TABLE IF NOT EXISTS reward_mappings (
  id            TEXT PRIMARY KEY,
  reward_id     TEXT NOT NULL,
  reward_title  TEXT NOT NULL DEFAULT '',
  kind          TEXT NOT NULL,             -- 'sound' | 'tts'
  sound_id      TEXT REFERENCES sounds(id) ON DELETE SET NULL,
  tts_overrides TEXT,                      -- JSON {providerId?,voiceId?,announceName?}
  enabled       INTEGER NOT NULL DEFAULT 1,
  created_at_ms INTEGER NOT NULL
);

-- Songrequests (§16): Zustand + erklärbarer Fehler (z. B. 'autoplay-blocked').
CREATE TABLE IF NOT EXISTS songrequests (
  id            TEXT PRIMARY KEY,
  provider      TEXT NOT NULL DEFAULT 'youtube',
  video_id      TEXT NOT NULL,
  title         TEXT NOT NULL DEFAULT '',
  channel_title TEXT NOT NULL DEFAULT '',
  requested_by  TEXT NOT NULL,             -- JSON {userId,displayName}
  duration_sec  INTEGER,
  state         TEXT NOT NULL DEFAULT 'queued',
  error_reason  TEXT,
  queued_at_ms  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_songrequests_state ON songrequests(state, queued_at_ms);

-- Sitzungsgrenzen des Recaps; Ereignisse liegen in `events` (siehe unten).
CREATE TABLE IF NOT EXISTS session_recap (
  session_id    TEXT PRIMARY KEY,
  started_at_ms INTEGER NOT NULL,
  ended_at_ms   INTEGER
);

-- Typisierte SessionRecapEvent-Rows (13 Kinds, §16): payload = JSON des Events.
-- Eine Tabelle (statt getrennter recap_events) — Recap liest events pro Sitzung.
CREATE TABLE IF NOT EXISTS events (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT REFERENCES session_recap(session_id) ON DELETE CASCADE,
  kind       TEXT NOT NULL,
  payload    TEXT NOT NULL,
  at_ms      INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_events_session ON events(session_id, at_ms);

-- Loyalität (§16): Kontostand + revisionssicheres Ledger.
CREATE TABLE IF NOT EXISTS loyalty_accounts (
  user_id        TEXT PRIMARY KEY,
  display_name   TEXT NOT NULL,
  points         INTEGER NOT NULL DEFAULT 0,
  earned_total   INTEGER NOT NULL DEFAULT 0,
  redeemed_total INTEGER NOT NULL DEFAULT 0,
  updated_at_ms  INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS loyalty_ledger (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL,
  delta         INTEGER NOT NULL,
  reason        TEXT NOT NULL DEFAULT '',
  created_at_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ledger_user ON loyalty_ledger(user_id, created_at_ms);

-- Giveaways (§16): Status draft/running/drawing/ended/cancelled.
CREATE TABLE IF NOT EXISTS giveaways (
  id                  TEXT PRIMARY KEY,
  title               TEXT NOT NULL,
  status              TEXT NOT NULL DEFAULT 'draft',
  keyword             TEXT NOT NULL,
  winner_id           TEXT,
  winner_display_name TEXT,
  created_at_ms       INTEGER NOT NULL,
  ended_at_ms         INTEGER
);
CREATE TABLE IF NOT EXISTS giveaway_entries (
  giveaway_id   TEXT NOT NULL REFERENCES giveaways(id) ON DELETE CASCADE,
  user_id       TEXT NOT NULL,
  display_name  TEXT NOT NULL,
  entered_at_ms INTEGER NOT NULL,
  PRIMARY KEY (giveaway_id, user_id)
);

-- Polls (§16): Optionen + eine Stimme pro Nutzer (Umstimmen = UPDATE).
CREATE TABLE IF NOT EXISTS polls (
  id            TEXT PRIMARY KEY,
  question      TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'draft',
  created_at_ms INTEGER NOT NULL,
  ends_at_ms    INTEGER
);
CREATE TABLE IF NOT EXISTS poll_options (
  poll_id TEXT NOT NULL REFERENCES polls(id) ON DELETE CASCADE,
  idx     INTEGER NOT NULL,
  label   TEXT NOT NULL,
  PRIMARY KEY (poll_id, idx)
);
CREATE TABLE IF NOT EXISTS poll_votes (
  poll_id      TEXT NOT NULL REFERENCES polls(id) ON DELETE CASCADE,
  user_id      TEXT NOT NULL,
  option_index INTEGER NOT NULL,
  voted_at_ms  INTEGER NOT NULL,
  PRIMARY KEY (poll_id, user_id)
);

-- Predictions (§16): Status open/locked/resolved/cancelled.
CREATE TABLE IF NOT EXISTS predictions (
  id                TEXT PRIMARY KEY,
  title             TEXT NOT NULL,
  status            TEXT NOT NULL DEFAULT 'open',
  winner_outcome_id TEXT,
  created_at_ms     INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS prediction_outcomes (
  id            TEXT PRIMARY KEY,
  prediction_id TEXT NOT NULL REFERENCES predictions(id) ON DELETE CASCADE,
  title         TEXT NOT NULL,
  points        INTEGER NOT NULL DEFAULT 0,
  backers       INTEGER NOT NULL DEFAULT 0
);

-- TTS-Historie (§13): echte Zustände, keine simulierten Dauern.
CREATE TABLE IF NOT EXISTS tts_history (
  job_id        TEXT PRIMARY KEY,
  text          TEXT NOT NULL,
  state         TEXT NOT NULL,
  source        TEXT NOT NULL,
  route         TEXT NOT NULL,
  provider_id   TEXT NOT NULL,
  requested_by  TEXT,                      -- JSON {userId,displayName} | NULL
  error         TEXT,
  queued_at_ms  INTEGER NOT NULL,
  started_at_ms INTEGER,
  ended_at_ms   INTEGER
);

-- Moderations-Log (ModLogEntry): Aktion + Erfolg/Fehler ehrlich festhalten.
CREATE TABLE IF NOT EXISTS mod_log (
  id           TEXT PRIMARY KEY,
  at_ms        INTEGER NOT NULL,
  display_name TEXT NOT NULL,
  action       TEXT NOT NULL,              -- 'delete' | 'timeout' | 'ban'
  success      INTEGER NOT NULL,
  error        TEXT
);
CREATE INDEX IF NOT EXISTS idx_mod_log_at ON mod_log(at_ms);

-- Registrierte Secrets (§10): EncryptedSecret 1:1 (Salt/Nonce mitgespeichert).
-- Klartext hat hier keinen Platz; ohne aktivierte App-Sicherheit sind Werte
-- UNVERSCHLÜSSELT (Klartext-JSON) — der Status wird in der UI ehrlich angezeigt.
CREATE TABLE IF NOT EXISTS secret_meta (
  key        TEXT PRIMARY KEY,
  ciphertext TEXT NOT NULL,
  nonce      TEXT NOT NULL DEFAULT '',
  salt       TEXT NOT NULL DEFAULT '',
  version    INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
);

-- App-Sicherheit (§10): EIN Row (id=1). verifier = Argon2id-Hash des App-Passworts
-- (nur Verifikation, nie als Klartext); enabled=0 → Secrets unverschlüsselt.
CREATE TABLE IF NOT EXISTS security_meta (
  id         INTEGER PRIMARY KEY CHECK (id = 1),
  enabled    INTEGER NOT NULL DEFAULT 0,
  verifier   TEXT,
  created_at TEXT
);
