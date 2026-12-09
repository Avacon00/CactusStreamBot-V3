/**
 * Alias-Auflösung (§12): Aliase müssen dieselbe Aktivierung, Rolle und
 * Cooldown-Policy wie ihr Hauptbefehl verwenden — keine eigene Policy.
 */

import type { Command, CommandAlias } from "@cactus/contracts";

export interface AliasResolution {
  command: Command;
  viaAlias: string | null;
}

/**
 * Löst einen aufgerufenen Namen (mit oder ohne führendes "!") gegen Befehle und
 * Aliase auf. Alias-Fund → Hauptbefehl; Direktfund → Befehl selbst.
 */
export function resolveAlias(
  invokedName: string,
  commands: readonly Command[],
  aliases: readonly CommandAlias[],
): AliasResolution | null {
  const name = normalizeCommandName(invokedName);
  if (!name) return null;

  const direct = commands.find((c) => c.name === name);
  if (direct) return { command: direct, viaAlias: null };

  const alias = aliases.find((a) => a.alias === name);
  if (!alias) return null;
  const target = commands.find((c) => c.id === alias.commandId);
  if (!target) return null;
  return { command: target, viaAlias: alias.alias };
}

export function normalizeCommandName(raw: string): string {
  const trimmed = raw.trim().toLowerCase();
  return trimmed.startsWith("!") ? trimmed.slice(1) : trimmed;
}

/** true, wenn der Text wie ein Befehlsaufruf aussieht (führendes "!"). */
export function looksLikeCommand(text: string): boolean {
  return text.trimStart().startsWith("!");
}
