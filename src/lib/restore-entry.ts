type Translate = (key: string, params?: Record<string, string | number>) => string;

const TABLES = new Set([
  "settings", "dashboard_layout", "commands", "command_aliases", "sounds", "reward_mappings", "songrequests",
  "session_recap", "events", "loyalty_accounts", "loyalty_ledger", "giveaways", "giveaway_entries", "polls",
  "poll_options", "poll_votes", "predictions", "prediction_outcomes", "tts_history", "mod_log", "secret_meta",
  "quotes", "actions", "counters", "viewer_samples", "eventsub_seen",
]);

/** Zeilen des Wiederherstellungs-Berichts (aus Rust, mit Tabellennamen) in Worten; Unbekanntes bleibt unverändert. */
export function restoreEntryText(t: Translate, entry: string): string {
  const media = /^media: (\d+) files verified$/.exec(entry);
  if (media) return t("settings.backup.restore.entry.media", { count: media[1] ?? "" });
  const row = /^(\w+): (?:(\d+) rows( \(already present\))?|empty)$/.exec(entry);
  const table = row?.[1] ?? "";
  if (!row || !TABLES.has(table)) return entry;
  const name = t(`settings.backup.restore.table.${table}`);
  if (row[2] === undefined) return t("settings.backup.restore.entry.empty", { name });
  return t(row[3] ? "settings.backup.restore.entry.present" : "settings.backup.restore.entry.rows", { name, count: row[2] });
}
