-- CactusStreamBot V3 — Migration 3: Soundboard-Kategorien und Reward-Metadaten.
ALTER TABLE sounds ADD COLUMN category TEXT;

ALTER TABLE reward_mappings ADD COLUMN video_path TEXT;
-- NULL behält die Standardanzeige für bestehende Zuordnungen bei.
ALTER TABLE reward_mappings ADD COLUMN show_alert INTEGER;
ALTER TABLE reward_mappings ADD COLUMN alert_text TEXT;
ALTER TABLE reward_mappings ADD COLUMN cost INTEGER;
