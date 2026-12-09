import { errorHasMarker, ipc } from "@/services/ipc";

export type LauncherBrowser = { kind: "system" } | { kind: "selected"; appId: string };
export type LauncherIcon = "discord" | "instagram" | "x" | "twitch" | "youtube" | "link" | "app";
type LauncherTarget =
  | { kind: "app"; appId: string }
  | { kind: "web"; url: string; browser: LauncherBrowser | null }
  | { kind: "twitch"; browser: LauncherBrowser | null };

export interface LauncherEntry {
  id: string;
  name: string;
  icon: LauncherIcon;
  target: LauncherTarget;
}

export interface LauncherPrefs {
  defaultBrowser: LauncherBrowser | null;
  entries: LauncherEntry[];
}

export interface LauncherChoice {
  id: string;
  name: string;
  kind: "program" | "browser";
  available: boolean;
}

export const CREATOR_SETTINGS_LINK = "/settings/localControl?focus=creator-shortcuts";

export function launcherErrorKey(error: unknown): string {
  if (errorHasMarker(error, "launcher-browser-missing")) return "creator.errors.browserMissing";
  if (errorHasMarker(error, "launcher-program-missing")) return "creator.errors.programMissing";
  if (errorHasMarker(error, "launcher-twitch-channel")) return "creator.errors.channelMissing";
  if (errorHasMarker(error, "launcher-https-required")) return "creator.errors.httpsRequired";
  if (errorHasMarker(error, "launcher-invalid-program")) return "creator.errors.invalidProgram";
  return "creator.errors.failed";
}

export const creatorLauncher = {
  config: () => ipc<LauncherPrefs>("launcher_config"),
  choices: () => ipc<LauncherChoice[]>("launcher_choices"),
  chooseFile: (kind: LauncherChoice["kind"], title: string) =>
    ipc<LauncherChoice | null>("launcher_choose_file", { kind, title }),
  save: (prefs: LauncherPrefs) => ipc<LauncherPrefs>("launcher_save", { prefs }),
  open: (id: string, channel?: string) => ipc<void>("launcher_open", { id, channel: channel ?? null }),
  openTwitch: (channel: string) => ipc<void>("launcher_twitch_manager", { channel }),
};
