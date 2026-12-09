import { describe, expect, it } from "vitest";
import type { Command, CommandAlias } from "@cactus/contracts";
import { looksLikeCommand, normalizeCommandName, resolveAlias } from "./aliases";
import { makeCommand } from "./test-utils";

const commands: Command[] = [
  makeCommand({ id: "c1", name: "discord" }),
  makeCommand({ id: "c2", name: "uptime", enabled: false }),
];
const aliases: CommandAlias[] = [
  { id: "a1", alias: "dc", commandId: "c1" },
  { id: "a2", alias: "kaputt", commandId: "fehlt" },
];

describe("resolveAlias (§12: Aliase nutzen die Policy des Hauptbefehls)", () => {
  it("Direkttreffer mit und ohne '!'", () => {
    expect(resolveAlias("!discord", commands, aliases)?.command.id).toBe("c1");
    expect(resolveAlias("discord", commands, aliases)?.command.id).toBe("c1");
    expect(resolveAlias("!discord", commands, aliases)?.viaAlias).toBeNull();
  });

  it("Alias zeigt auf Hauptbefehl (Policy kommt von dort)", () => {
    const r = resolveAlias("!dc", commands, aliases);
    expect(r?.command.id).toBe("c1");
    expect(r?.viaAlias).toBe("dc");
    // Hauptbefehl-Zustand (enabled/userLevel/cooldown) ist maßgeblich:
    expect(r?.command.enabled).toBe(true);
  });

  it("Alias mit fehlendem Hauptbefehl → null (kein Geisterbefehl)", () => {
    expect(resolveAlias("!kaputt", commands, aliases)).toBeNull();
  });

  it("unbekannter Name → null; Case-insensitiv", () => {
    expect(resolveAlias("!gibtsnicht", commands, aliases)).toBeNull();
    expect(resolveAlias("!DISCORD", commands, aliases)?.command.id).toBe("c1");
  });

  it("deaktivierter Hauptbefehl bleibt deaktiviert auffindbar — Entscheidung liegt bei canRunCommand", () => {
    expect(resolveAlias("!uptime", commands, aliases)?.command.enabled).toBe(false);
  });
});

describe("normalizeCommandName / looksLikeCommand", () => {
  it("normalisiert führendes '!' und Kleinbuchstaben", () => {
    expect(normalizeCommandName("!DC")).toBe("dc");
    expect(normalizeCommandName(" dc ")).toBe("dc");
  });

  it("looksLikeCommand erkennt nur führendes '!'", () => {
    expect(looksLikeCommand("!tts hallo")).toBe(true);
    expect(looksLikeCommand("  !tts")).toBe(true);
    expect(looksLikeCommand("hallo !tts")).toBe(false);
  });
});
