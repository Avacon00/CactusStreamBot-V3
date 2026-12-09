/**
 * Gemeinsamer Suchindex: die Einstellungs-Suche und die Befehlspalette lesen dieselben Synonyme,
 * damit ein Begriff an beiden Stellen dasselbe findet.
 */

import type { SettingsSectionId } from "@/pages/settings/section-ids";

/**
 * Suchsynonyme je Abschnitt — bewusst DE + EN gemischt, weil Nutzende in
 * beiden Sprachen tippen; der Titel wird zusätzlich in der aktiven Sprache
 * gematcht. Einpflege-Kurztabelle, kein Volltextindex: neue Settings-
 * Schlüssel-Synonyme hier ergänzen, wenn ein Abschnitt umbenannt wird.
 */
export const SECTION_SYNONYMS: Record<SettingsSectionId, readonly string[]> = {
  accounts: ["twitch", "youtube", "plattform", "platform", "konto", "account", "kanal", "channel", "verbindung", "token", "login", "chat", "oauth", "device", "device-code", "twitchtokengenerator", "generator"],
  obs: ["obs", "szenen", "scenes", "switcher", "websocket", "studio", "streaming"],
  appearance: ["darstellung", "appearance", "theme", "design", "farbe", "color", "farbschema", "hell", "light", "dunkel", "dark", "system", "schrift", "font", "größe", "scale", "textgröße", "bewegung", "motion", "reduziert", "autostart", "startup", "systemstart", "auto-start"],
  audio: ["audio", "ton", "tonspur", "tonspuren", "audio track", "sound", "lautstärke", "volume", "pegel", "level", "mixer", "mikrofon", "microphone", "input", "output", "ausgabe", "geräte", "devices", "monitoring"],
  tts: ["tts", "sprache", "speech", "voice", "stimme", "vorlesen", "reader", "piper", "edge", "text to speech", "lesestimme", "elevenlabs", "polly"],
  songRequests: ["song", "songs", "songrequest", "songrequests", "song-wünsche", "musik", "music", "!sr", "sr", "youtube", "wunsch", "wünsche", "request", "requests", "queue", "warteschlange", "lied", "lieder", "spotify", "lastfm", "last.fm", "scrobble", "now playing"],
  loyalty: ["loyalty", "engagement", "treue", "treuepunkte", "punkte", "points", "punkte-shop", "shop", "rewards", "belohnungen", "redeem", "!redeem"],
  alerts: ["alert", "alerts", "alertbox", "benachrichtigung", "follow", "sub", "abo", "resub", "bits", "cheer", "raid", "geschenk", "gift", "sound", "gif", "bild", "image", "vorlage", "template"],
  security: ["sicherheit", "security", "passwort", "password", "pin", "verschlüsselung", "encryption", "geheimnis", "secret", "app-sicherheit", "sperre", "lock"],
  backup: ["backup", "sicherung", "restore", "wiederherstellen", "export", "import", "daten", "data", "datei", "file", "download", "upload"],
  localControl: ["lokal", "handy", "smartphone", "fernsteuerung", "phone remote", "creator-schnellzugriff", "creator shortcuts", "local", "stream deck", "deck", "elgato", "key light", "keylight", "licht", "light", "ulanzi", "discord", "webhook", "ko-fi", "kofi", "hardware", "alertbox", "tray", "schließen", "close", "quit", "minimieren"],
  cloudSync: ["cloud", "sync", "server", "edition", "bridge", "brücke", "relay", "mandant", "tenant", "synchronisation", "remote"],
  support: ["support", "hilfe", "help", "ideen", "ideas", "feedback", "fehler", "bug", "info", "about", "über", "version", "twitch-kanal", "kontakt", "wizard", "einrichtung", "setup"],
};

export interface ExternalFeatureHint {
  to: string;
  labelKey: string;
  keywords: readonly string[];
}

export const EXTERNAL_FEATURES: readonly ExternalFeatureHint[] = [
  { to: "/commands", labelKey: "nav.commands", keywords: ["befehl", "befehle", "command", "commands", "alias", "aliase", "timer", "timers", "counter", "zähler", "!so", "!watchtime", "!roulette", "!duel", "!clip", "systembefehle"] },
  { to: "/moderation", labelKey: "nav.moderation", keywords: ["moderation", "automod", "mod", "filter", "links", "caps", "spam", "blacklist", "whitelist", "timeout", "ban", "unban", "schutz"] },
  { to: "/community", labelKey: "nav.community", keywords: ["community", "punkte", "points", "loyalty", "kanalpunkte", "channel points", "shop", "giveaway", "verlosung", "poll", "umfrage", "vote", "goal", "ziel", "subathon", "recap"] },
  { to: "/soundboard", labelKey: "nav.soundboard", keywords: ["soundboard", "sound", "sounds", "sfx", "kanalpunkte", "channel points", "reward", "redeem"] },
  { to: "/overlays", labelKey: "nav.overlays", keywords: ["overlay", "overlays", "browser-quelle", "browser source", "alert", "alerts", "alertbox", "kofi", "gateway"] },
];

export function sectionMatches(id: SettingsSectionId, normalized: string, title: string): boolean {
  if (title.toLowerCase().includes(normalized)) return true;
  return SECTION_SYNONYMS[id].some((word) => word.includes(normalized));
}
