import { describe, expect, it } from "vitest";
import type { ChatRole } from "@cactus/contracts";
import { canRunCommand, evaluateRoleSet, meetsUserLevel } from "./command-policy";
import { makeCommand } from "./test-utils";

const NOW = 1_700_000_000_000;

function policy(roles: ChatRole[], overrides: Parameters<typeof makeCommand>[0] = {}, extra = {}) {
  return canRunCommand({
    command: makeCommand(overrides),
    senderRoles: roles,
    senderUserId: "u1",
    nowMs: NOW,
    cooldownSeconds: 0,
    isLive: true,
    ...extra,
  });
}

describe("Rollenmatrix (§12 inkl. dokumentierter VIP≡Subscriber-Gleichgewichtung)", () => {
  it("broadcaster darf alles", () => {
    expect(policy(["broadcaster"], { userLevel: "moderator" }).allowed).toBe(true);
  });

  it("moderator erfüllt moderator-Level und lässt VIP/Subs darunter zu? NEIN — mod-Level erfordert mind. mod", () => {
    expect(policy(["moderator"], { userLevel: "moderator" }).allowed).toBe(true);
    expect(policy(["vip"], { userLevel: "moderator" }).allowed).toBe(false);
    expect(policy(["subscriber"], { userLevel: "moderator" }).allowed).toBe(false);
  });

  it("dokumentierte Einschränkung: VIP-Requirement umfasst auch Subscriber (Originalverhalten)", () => {
    expect(policy(["vip"], { userLevel: "vip" }).allowed).toBe(true);
    // VIP ≡ Subscriber — bekannte Abweichung, sichtbar dokumentiert, keine fachliche Gleichsetzung der Twitch-Rollen.
    expect(policy(["subscriber"], { userLevel: "vip" }).allowed).toBe(true);
    expect(policy(["everyone"], { userLevel: "vip" }).allowed).toBe(false);
  });

  it("everyone darf everyone-Befehle", () => {
    expect(policy(["everyone"], { userLevel: "everyone" }).allowed).toBe(true);
  });

  it("OPTION-A-Grundlage: explizite Rollenmengen unterscheiden VIP und Subscriber exakt", () => {
    // "VIP oder Moderator, aber kein reines Abo" — mit evaluateRoleSet ausdrückbar:
    const allowed: ChatRole[] = ["vip", "moderator", "broadcaster"];
    expect(evaluateRoleSet(allowed, ["vip"])).toBe(true);
    expect(evaluateRoleSet(allowed, ["moderator"])).toBe(true);
    expect(evaluateRoleSet(allowed, ["subscriber"])).toBe(false);
    expect(evaluateRoleSet(allowed, ["everyone"])).toBe(false);
  });
});

describe("Aktivierung & Cooldown", () => {
  it("deaktivierter Befehl wird abgelehnt", () => {
    const r = policy(["broadcaster"], { enabled: false });
    expect(r.allowed).toBe(false);
    expect(r.reason).toBe("disabled");
  });

  it("Cooldown pro Nutzer: innerhalb → abgelehnt mit Restzeit, danach → erlaubt", () => {
    const base = {
      command: makeCommand(),
      senderRoles: ["everyone"] as ChatRole[],
      senderUserId: "u1",
      cooldownSeconds: 15,
      isLive: true,
      lastRunByUserMs: { u1: NOW - 5_000 },
    };
    const denied = canRunCommand({ ...base, nowMs: NOW });
    expect(denied.allowed).toBe(false);
    expect(denied.reason).toBe("cooldown");
    expect(denied.cooldownRemainingMs).toBe(10_000);

    expect(canRunCommand({ ...base, nowMs: NOW + 15_000 }).allowed).toBe(true);
  });

  it("Cooldown gilt pro Nutzer — anderer Nutzer ist nicht blockiert", () => {
    const r = canRunCommand({
      command: makeCommand(),
      senderRoles: ["everyone"],
      senderUserId: "u2",
      nowMs: NOW,
      cooldownSeconds: 15,
      isLive: true,
      lastRunByUserMs: { u1: NOW - 1_000 },
    });
    expect(r.allowed).toBe(true);
  });

  it("Exakt am Cooldown-Ende (15.000 ms) ist erlaubt (Grenzwert)", () => {
    const r = canRunCommand({
      command: makeCommand(),
      senderRoles: ["everyone"],
      senderUserId: "u1",
      nowMs: NOW + 15_000,
      cooldownSeconds: 15,
      isLive: true,
      lastRunByUserMs: { u1: NOW },
    });
    expect(r.allowed).toBe(true);
  });
});

describe("Timer-bezogene Ablehnungen", () => {
  it("timerOnlyWhenLive blockiert bei offline", () => {
    const r = policy(["broadcaster"], { timerEnabled: true, timerOnlyWhenLive: true }, { isLive: false });
    expect(r.allowed).toBe(false);
    expect(r.reason).toBe("not-live");
  });

  it("timerMinChatMessages blockiert bei zu wenig Aktivität", () => {
    const r = policy(["broadcaster"], { timerEnabled: true, timerMinChatMessages: 5 }, { chatMessageCount: 4 });
    expect(r.allowed).toBe(false);
    expect(r.reason).toBe("insufficient-activity");
  });

  it("meetsUserLevel-Grenzen sind konsistent zur Hierarchie", () => {
    expect(meetsUserLevel(["subscriber"], "vip")).toBe(true); // dokumentierte Gleichgewichtung
    expect(meetsUserLevel(["vip"], "moderator")).toBe(false);
    expect(meetsUserLevel(["moderator"], "vip")).toBe(true);
  });
});
