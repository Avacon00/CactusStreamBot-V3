/**
 * TTS-Policy (§13).
 *
 * Referenz-Standardwerte: mindestens 50 Bits, Mindestrolle VIP (umfasst wegen der
 * dokumentierten Rollenprüfung auch Abonnenten, §12), Cooldown 15 s pro Nutzer.
 * Chatrollen und Rewardzugang sind GETRENNTE Wege: Eine Moderatorgrenze für den
 * Chatbefehl sperrt nicht die zugeordnete Belohnung.
 */

import { ROLE_HIERARCHY, type ChatRole, type TtsJobSource, type TtsSettings } from "@cactus/contracts";

export type TtsDenyReason =
  | "disabled"
  | "role"
  | "cooldown"
  | "insufficient-bits"
  | "redemptions-disabled"
  | "resubs-disabled";

export interface TtsPolicyInput {
  source: TtsJobSource;
  settings: TtsSettings;
  senderRoles: ChatRole[];
  bits?: number;
  /** Epoch-ms des letzten gesprochenen TTS desselben Nutzers. */
  lastSpokenAtMs?: number;
  nowMs: number;
  senderUserId?: string;
}

export interface TtsPolicyResult {
  allowed: boolean;
  reason?: TtsDenyReason;
  cooldownRemainingMs?: number;
}

export function shouldSpeakTts(input: TtsPolicyInput): TtsPolicyResult {
  const { source, settings, nowMs } = input;

  if (!settings.enabled) return { allowed: false, reason: "disabled" };

  // Preview ist der lokale Testpfad (§14): umgeht Rollen/Cooldown, bleibt aber an die
  // globale TTS-Freigabe gebunden.
  if (source === "preview") return { allowed: true };

  if (source === "bits") {
    if ((input.bits ?? 0) < settings.minBits) return { allowed: false, reason: "insufficient-bits" };
  }

  if (source === "reward") {
    // Rewardzugang ist ein eigener Weg: keine Chat-Rollenprüfung, aber die globale
    // Freigabe "Kanalpunkte-Belohnungen vorlesen" muss aktiv sein (§13).
    if (!settings.readChannelPointRedemptions) return { allowed: false, reason: "redemptions-disabled" };
    return { allowed: true };
  }

  if (source === "resub" && !settings.readResubs) {
    return { allowed: false, reason: "resubs-disabled" };
  }

  // command / soundboard: Rollen- und Cooldownprüfung.
  if (source === "command" || source === "soundboard") {
    const weight = input.senderRoles.reduce((m, r) => Math.max(m, ROLE_HIERARCHY[r] ?? 0), 0);
    const required = ROLE_HIERARCHY[settings.minRole] ?? 0;
    if (weight < required) return { allowed: false, reason: "role" };
  }

  if (settings.cooldownSeconds > 0 && input.lastSpokenAtMs !== undefined && input.senderUserId) {
    const cooldownMs = settings.cooldownSeconds * 1000;
    const elapsed = nowMs - input.lastSpokenAtMs;
    if (elapsed < cooldownMs) {
      return { allowed: false, reason: "cooldown", cooldownRemainingMs: cooldownMs - elapsed };
    }
  }

  return { allowed: true };
}

/**
 * !tts, !speak und !say verwenden dieselbe Befehlspolitik (§13).
 * Liefert den vorzulesenden Text ohne Trigger-Wort (ohne führendes "!").
 */
export function extractTtsText(text: string, commandNames: readonly string[]): string | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith("!")) return null;
  const spaceIdx = trimmed.search(/\s/);
  const invoked = (spaceIdx === -1 ? trimmed : trimmed.slice(0, spaceIdx)).slice(1).toLowerCase();
  if (!commandNames.includes(invoked)) return null;
  const rest = spaceIdx === -1 ? "" : trimmed.slice(spaceIdx + 1);
  return rest.trim();
}
