/**
 * Test-Factory — NUR in Tests verwenden (§01: Fixtures ausschließlich in Tests).
 */

import type { CommandWithTimer } from "@cactus/contracts";

export function makeCommand(overrides: Partial<CommandWithTimer> = {}): CommandWithTimer {
  return {
    id: "cmd-1",
    name: "test",
    response: "Antwort {user}",
    count: 0,
    enabled: true,
    userLevel: "everyone",
    cooldownSeconds: 0,
    origin: "custom",
    timerEnabled: false,
    timerIntervalMinutes: 5,
    timerInitialDelayMinutes: 0,
    timerMinChatMessages: 0,
    timerOnlyWhenLive: false,
    timerRandomDelayMinutes: 0,
    timerLastRunAt: null,
    ...overrides,
  };
}

/** Deterministische rng für Timer-Tests (immer 0.5). */
export const fixedRng = (value = 0.5): (() => number) => () => value;
