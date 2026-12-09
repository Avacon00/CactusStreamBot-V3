import { expect, it } from "vitest";
import de from "@/languages/de.json";
import { statusText } from "./status-text";

const t = (key: string, params: Record<string, string | number> = {}) => {
  const template = key.split(".").reduce<unknown>((node, part) => (node as Record<string, unknown>)?.[part], de);
  if (typeof template !== "string") throw new Error(`missing key ${key}`);
  return template.replace(/\{(\w+)\}/g, (_, name: string) => String(params[name]));
};

it("übersetzt die bekannten Meldungen und lässt unbekannte unverändert", () => {
  for (const [raw, shown] of [
    ["app security is locked — unlock first", "App-Sicherheit ist gesperrt – bitte zuerst entsperren."],
    ["28 subscriptions", "28 Ereignis-Abos"],
    ["socket closed (1001) — retry in 4s", "Neuer Versuch in 4 s"],
    ["OBS closed the connection before Identified (code 4009: Authentication failed.)", "OBS hat das Passwort abgelehnt."],
    ["OBS websocket error (ws://localhost:4455)", "OBS ist nicht erreichbar. Läuft OBS mit aktiviertem WebSocket-Server?"],
    ["Twitch access token is invalid", "Das Twitch-Token ist ungültig."],
    ["audio playback failed: Kaputt", "„Kaputt“ lässt sich nicht abspielen."],
    ["no local TTS engine available — install espeak-ng", "Keine eSpeak-Stimme gefunden. Wähle bei „Provider“ eine andere, zum Beispiel WebSpeech."],
    ["webspeech cannot produce transferable audio — use the OBS route with espeak, ElevenLabs or Piper (§14)", "Diese Stimme kann nicht über die OBS-Quelle sprechen. Wähle eine andere oder schalte die OBS-Ausgabe unter Einstellungen → Audio aus."],
    ["TTS is disabled (Settings → TTS)", "Die Sprachausgabe ist ausgeschaltet (Einstellungen → Sprachausgabe)."],
    ["etwas ganz Neues", "etwas ganz Neues"],
  ] as const) {
    expect(statusText(t, raw)).toBe(shown);
  }
});
