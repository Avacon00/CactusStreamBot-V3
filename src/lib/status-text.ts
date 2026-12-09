/**
 * Meldungen aus Diensten und Rust sind englische Fachtexte. Die bekannten übersetzt die Oberfläche hier an einer
 * Stelle; Unbekanntes bleibt der Rohtext, damit nie etwas verschluckt wird (Live-Probe 08.12.2026).
 */

type Translate = (key: string, params?: Record<string, string | number>) => string;
type Rule = [RegExp, string, ((match: RegExpExecArray) => Record<string, string | number>)?];

const RULES: Rule[] = [
  [/app security is locked/i, "locked"],
  [/^Twitch chat login failed/i, "chatLogin"],
  [/^(\d+)\/(\d+) subscriptions — failed: (.*?) — first error/i, "subscriptionsPartial", (m) => ({ ok: m[1] ?? "", total: m[2] ?? "", failed: m[3] ?? "" })],
  [/^all subscriptions failed — (.*)$/i, "subscriptionsNone", (m) => ({ error: m[1] ?? "" })],
  [/^(\d+) subscriptions$/i, "subscriptions", (m) => ({ count: m[1] ?? "" })],
  [/retry in (\d+)s$/i, "retry", (m) => ({ seconds: m[1] ?? "" })],
  [/^socket closed \((\d+)\)$/i, "socketClosed", (m) => ({ code: m[1] ?? "" })],
  [/^(missing Twitch access token|no access token stored)/i, "noToken"],
  [/^missing Twitch client ID/i, "noClientId"],
  [/^Twitch disabled/i, "twitchDisabled"],
  [/^refreshing Twitch access token/i, "refreshing"],
  [/^invalid Twitch channel login/i, "badChannel"],
  [/^stopped( by user)?$/i, "stopped"],
  [/Twitch access token is invalid/i, "tokenInvalid"],
  [/belongs to a different client ID/i, "tokenOtherClient"],
  [/code 4009|authentication failed/i, "obsPassword"],
  [/^OBS requires a password/i, "obsPasswordMissing"],
  [/^OBS (closed the connection|connection closed) \(code (\d+)/i, "obsClosed", (m) => ({ code: m[2] ?? "" })],
  [/before Identified|^OBS (did not complete the handshake|connection failed|websocket error)/i, "obsUnreachable"],
  [/^OBS is not connected/i, "obsNotConnected"],
  [/^audio playback failed: (.*)$/i, "audioFailed", (m) => ({ name: m[1] ?? "" })],
  [/^no local TTS engine available/i, "ttsNoEngine"],
  [/cannot produce transferable audio/i, "ttsNoObs"],
  [/^TTS is disabled/i, "ttsDisabled"],
  [/^discord disabled or not selected/i, "discordOff"],
  [/^chat not connected/i, "chatNotConnected"],
  [/^chat budget used up/i, "chatBudget"],
];

export function statusText(t: Translate, raw: string): string;
export function statusText(t: Translate, raw: string | undefined): string | undefined;
export function statusText(t: Translate, raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  for (const [pattern, key, params] of RULES) {
    const match = pattern.exec(raw);
    if (match) return t(`statusText.${key}`, params?.(match));
  }
  return raw;
}
