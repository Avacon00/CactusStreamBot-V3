/**
 * Befehlspolitik (§12).
 *
 * Rollen-Hierarchie: broadcaster > moderator > vip = subscriber > everyone.
 * Die Gleichgewichtung von VIP und Subscriber ist eine DOKUMENTIERTE EINSCHRÄNKUNG
 * des Originals (§12 "bekannte Abweichung"): Bei originalgetreuem Nachbau sichtbar
 * erklären; die explizite Rollenmengen-Variante (evaluateRoleSet) ist die Grundlage
 * für OPTION A — Umsetzung nur nach Freigabe.
 */

import { ROLE_HIERARCHY, type ChatRole, type CommandWithTimer, type UserLevel } from "@cactus/contracts";

export type CommandDenyReason = "disabled" | "level" | "cooldown" | "not-live" | "insufficient-activity";

export interface CommandPolicyInput {
  command: CommandWithTimer;
  senderRoles: ChatRole[];
  /** Epoch-ms des letzten erfolgreichen Laufs JE NUTZER (Cooldown pro Nutzer, §13). */
  lastRunByUserMs?: Record<string, number>;
  senderUserId: string;
  nowMs: number;
  cooldownSeconds: number;
  isLive: boolean;
  /** Chat-Nachrichten seit letztem Timer-Lauf (für Timer-Entscheidungen). */
  chatMessageCount?: number;
}

export interface CommandPolicyResult {
  allowed: boolean;
  reason?: CommandDenyReason;
  cooldownRemainingMs?: number;
}

/** Höchste Rolle des Senders gemäß (dokumentiert gleichgewichteter) Hierarchie. */
export function senderWeight(roles: ChatRole[]): number {
  return roles.reduce((max, r) => Math.max(max, ROLE_HIERARCHY[r] ?? 0), 0);
}

export function meetsUserLevel(roles: ChatRole[], required: UserLevel): boolean {
  return senderWeight(roles) >= (ROLE_HIERARCHY[required] ?? 0);
}

/**
 * Explizite Rollenmengen-Prüfung (OPTION-A-Grundlage): "VIP oder Moderator, aber kein
 * reines Abo" ist hier exakt ausdrückbar. Im Default-Pfad (meetsUserLevel) bleibt die
 * dokumentierte VIP≡Subscriber-Gleichgewichtung erhalten.
 */
export function evaluateRoleSet(allowedRoles: ChatRole[], senderRoles: ChatRole[]): boolean {
  return senderRoles.some((r) => allowedRoles.includes(r));
}

export function canRunCommand(input: CommandPolicyInput): CommandPolicyResult {
  const { command, senderRoles, nowMs, cooldownSeconds, senderUserId, isLive } = input;

  if (!command.enabled) {
    return { allowed: false, reason: "disabled" };
  }
  if (!meetsUserLevel(senderRoles, command.userLevel)) {
    return { allowed: false, reason: "level" };
  }
  if (cooldownSeconds > 0 && input.lastRunByUserMs) {
    const last = input.lastRunByUserMs[senderUserId];
    if (last !== undefined) {
      const elapsed = nowMs - last;
      const cooldownMs = cooldownSeconds * 1000;
      if (elapsed < cooldownMs) {
        return { allowed: false, reason: "cooldown", cooldownRemainingMs: cooldownMs - elapsed };
      }
    }
  }
  // Live-only betrifft Timer-gesteuerte Läufe; interaktive Befehle bleiben auch offline nutzbar.
  if (command.timerEnabled && command.timerOnlyWhenLive && !isLive) {
    return { allowed: false, reason: "not-live" };
  }
  if (
    command.timerEnabled &&
    command.timerMinChatMessages > 0 &&
    input.chatMessageCount !== undefined &&
    input.chatMessageCount < command.timerMinChatMessages
  ) {
    return { allowed: false, reason: "insufficient-activity" };
  }
  return { allowed: true };
}
