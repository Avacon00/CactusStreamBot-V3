/**
 * Settings-Abschnitts-IDs (§07) — geteilte Liste, damit Navigation
 * (SettingsPage), Breadcrumb (Topbar) und Deep-Links (/settings/:section)
 * dieselben IDs verwenden. i18n: Titel je ID unter `settings.sections.<id>`.
 */

export type SettingsSectionId =
  | "accounts"
  | "obs"
  | "appearance"
  | "audio"
  | "tts"
  | "songRequests"
  | "loyalty"
  | "alerts"
  | "security"
  | "backup"
  | "localControl"
  | "cloudSync"
  | "support";

export const SETTINGS_SECTION_IDS: readonly SettingsSectionId[] = [
  "accounts",
  "obs",
  "appearance",
  "audio",
  "tts",
  "songRequests",
  "loyalty",
  "alerts",
  "security",
  "backup",
  "localControl",
  "cloudSync",
  "support",
];

export function isSettingsSectionId(value: string): value is SettingsSectionId {
  return (SETTINGS_SECTION_IDS as readonly string[]).includes(value);
}
