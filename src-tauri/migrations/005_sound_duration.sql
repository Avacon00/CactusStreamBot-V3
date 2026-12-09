-- CactusStreamBot V3 — Migration 5: Dauer der Sounds für die Soundboard-Pads ("4 Sek.").
-- NULL = unbekannt (bestehende Sounds); die App trägt die Dauer beim ersten Anzeigen aus der Audiodatei nach.
ALTER TABLE sounds ADD COLUMN duration_ms INTEGER;
