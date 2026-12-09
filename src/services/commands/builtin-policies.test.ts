import { beforeEach, describe, expect, it, vi } from "vitest";
import { BUILTIN_COMMAND_DEFAULTS, BUILTIN_COMMAND_KEYS, BUILTIN_COMMAND_TRIGGERS, resolveBuiltinPolicies } from "@cactus/contracts";

const { getAll, set } = vi.hoisted(() => ({ getAll: vi.fn(), set: vi.fn() }));
vi.mock("@/services/database/repositories/settings", () => ({ settingsRepo: { getAll, set } }));
const { reportStorageFailure } = vi.hoisted(() => ({ reportStorageFailure: vi.fn() }));
vi.mock("@/services/database/storage-health", () => ({ reportStorageFailure }));

import { getBuiltinPolicies, resetBuiltinPoliciesCache, saveBuiltinPolicies } from "./builtin-policies";

describe("resolveBuiltinPolicies", () => {
  it("returns today's behaviour when nothing is stored", () => {
    const policies = resolveBuiltinPolicies(undefined);
    expect(policies).toEqual(BUILTIN_COMMAND_DEFAULTS);
    // Wer nichts ändert, merkt nichts: Moderator-Befehle bleiben für Moderatoren, vote behält seine 5 s.
    for (const key of ["shoutout", "marker", "replay", "raid", "unraid"] as const) {
      expect(policies[key].userLevel).toBe("moderator");
    }
    expect(policies.clip.userLevel).toBe("everyone");
    expect(policies.vote.cooldownSeconds).toBe(5);
  });

  it("applies valid overrides per field and falls back per field for anything invalid", () => {
    const policies = resolveBuiltinPolicies({
      clip: { enabled: false, userLevel: "subscriber", cooldownSeconds: 30 },
      marker: { userLevel: "king", cooldownSeconds: -4, enabled: "yes" },
      raid: { cooldownSeconds: 99_999 },
      vote: { cooldownSeconds: 12.9 },
      nonsense: { enabled: false },
    });
    expect(policies.clip).toEqual({ enabled: false, userLevel: "subscriber", cooldownSeconds: 30 });
    expect(policies.marker).toEqual(BUILTIN_COMMAND_DEFAULTS.marker);
    expect(policies.raid).toEqual(BUILTIN_COMMAND_DEFAULTS.raid);
    expect(policies.vote.cooldownSeconds).toBe(12);
    expect(Object.keys(policies).sort()).toEqual([...BUILTIN_COMMAND_KEYS].sort());
  });

  it("ignores stored values that are not an object", () => {
    for (const bad of [null, 5, "x", [], [1]]) expect(resolveBuiltinPolicies(bad)).toEqual(BUILTIN_COMMAND_DEFAULTS);
  });

  it("maps every chat trigger, aliases included, to a known policy key", () => {
    expect(BUILTIN_COMMAND_TRIGGERS.wt).toBe("watchtime");
    expect(BUILTIN_COMMAND_TRIGGERS.so).toBe("shoutout");
    expect(BUILTIN_COMMAND_TRIGGERS.kapitel).toBe("marker");
    expect(BUILTIN_COMMAND_TRIGGERS.var).toBe("replay");
    for (const key of Object.values(BUILTIN_COMMAND_TRIGGERS)) expect(BUILTIN_COMMAND_KEYS).toContain(key);
    for (const key of BUILTIN_COMMAND_KEYS) expect(Object.values(BUILTIN_COMMAND_TRIGGERS)).toContain(key);
  });
});

describe("builtin policy store", () => {
  beforeEach(() => {
    resetBuiltinPoliciesCache();
    getAll.mockReset().mockResolvedValue({});
    set.mockReset().mockResolvedValue(undefined);
    reportStorageFailure.mockReset();
  });

  it("reads once and keeps the answer in memory", async () => {
    getAll.mockResolvedValue({ "commands.builtinPolicies": { clip: { cooldownSeconds: 30 } } });
    expect((await getBuiltinPolicies()).clip.cooldownSeconds).toBe(30);
    await getBuiltinPolicies();
    expect(getAll).toHaveBeenCalledTimes(1);
  });

  it("locks all builtin commands on a read error and tries again next time", async () => {
    getAll.mockRejectedValueOnce(new Error("db locked"));
    getAll.mockResolvedValueOnce({ "commands.builtinPolicies": { clip: { cooldownSeconds: 30 } } });
    const locked = await getBuiltinPolicies();
    expect(Object.keys(locked).sort()).toEqual([...BUILTIN_COMMAND_KEYS].sort());
    for (const key of BUILTIN_COMMAND_KEYS) expect(locked[key].enabled).toBe(false);
    // Rolle und Cooldown bleiben gültige Werte.
    expect(locked.raid.userLevel).toBe("moderator");
    const reloaded = await getBuiltinPolicies();
    expect(getAll).toHaveBeenCalledTimes(2);
    expect(reloaded.clip).toEqual({ ...BUILTIN_COMMAND_DEFAULTS.clip, cooldownSeconds: 30 });
    expect(reloaded.clip.enabled).toBe(true);
  });

  it("keeps a stored restriction in force after a failed first read", async () => {
    const stored = { "commands.builtinPolicies": { roulette: { enabled: false } } };
    getAll.mockRejectedValueOnce(new Error("db locked")).mockResolvedValue(stored);
    expect((await getBuiltinPolicies()).roulette.enabled).toBe(false);
    const reloaded = await getBuiltinPolicies();
    expect(reloaded.roulette.enabled).toBe(false);
    expect(reloaded.vote.enabled).toBe(true);
  });

  it("reports a failing read only once, not for every chat message", async () => {
    getAll.mockRejectedValue(new Error("db locked"));
    await getBuiltinPolicies();
    await getBuiltinPolicies();
    await getBuiltinPolicies();
    expect(getAll).toHaveBeenCalledTimes(3);
    expect(reportStorageFailure).toHaveBeenCalledTimes(1);
    expect(reportStorageFailure).toHaveBeenCalledWith("commands.builtinPolicies.read", expect.any(Error));
  });

  it("stores only deviations, stores nothing when everything is default, and updates the memory", async () => {
    const changed = resolveBuiltinPolicies({ clip: { cooldownSeconds: 60 } });
    await saveBuiltinPolicies(changed);
    expect(set).toHaveBeenLastCalledWith("commands.builtinPolicies", { clip: { enabled: true, userLevel: "everyone", cooldownSeconds: 60 } });
    expect((await getBuiltinPolicies()).clip.cooldownSeconds).toBe(60);
    expect(getAll).not.toHaveBeenCalled();
    await saveBuiltinPolicies(resolveBuiltinPolicies(undefined));
    expect(set).toHaveBeenLastCalledWith("commands.builtinPolicies", null);
  });

  it("does not change the memory when saving fails", async () => {
    await getBuiltinPolicies();
    set.mockRejectedValue(new Error("disk full"));
    await expect(saveBuiltinPolicies(resolveBuiltinPolicies({ clip: { enabled: false } }))).rejects.toThrow("disk full");
    expect((await getBuiltinPolicies()).clip.enabled).toBe(true);
  });
});
