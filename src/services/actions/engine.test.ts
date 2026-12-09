import { describe, expect, it, vi } from "vitest";
import { DEFAULT_ACTION_CONDITIONS, type ActionDefinition, type ActionStep, type NormalizedChatMessage, type TwitchEvent } from "@cactus/contracts";
import { ACTION_QUEUE, CHAT_BUDGET, createActionEngine, type ActionDeps, type ActionRunLog } from "./engine";

function action(patch: Partial<ActionDefinition> & { steps: ActionStep[] }): ActionDefinition {
  return {
    id: "a1",
    name: "Test",
    enabled: true,
    trigger: { kind: "command", name: "tod" },
    conditions: { ...DEFAULT_ACTION_CONDITIONS },
    runCount: 0,
    lastRunAtMs: null,
    createdAtMs: 0,
    updatedAtMs: 0,
    ...patch,
  };
}

function setup(actions: ActionDefinition[], over: Partial<ActionDeps> = {}) {
  let now = 1_000_000;
  const counters: Record<string, number> = {};
  const logs: ActionRunLog[] = [];
  const sent: string[] = [];
  const deps: ActionDeps = {
    nowMs: () => now,
    rng: () => 0,
    sleep: vi.fn(async (ms: number) => { now += ms; }),
    isLive: () => true,
    chatConnected: () => true,
    loadActions: async () => actions,
    recordRun: vi.fn(async () => undefined),
    countersGet: async (names) => Object.fromEntries(names.filter((n) => n in counters).map((n) => [n, counters[n] as number])),
    countersApply: async (name, op, value) => {
      counters[name] = op === "reset" ? 0 : op === "set" ? value : (counters[name] ?? 0) + (op === "add" ? value : -value);
      return counters[name] as number;
    },
    buildVars: async (ctx) => ({ user: ctx.user, text: ctx.text ?? "", amount: ctx.amount }),
    sendChat: (t) => { sent.push(t); },
    playSound: vi.fn(async () => undefined),
    publishAlert: vi.fn(async () => undefined),
    setScene: vi.fn(async () => undefined),
    speak: vi.fn(),
    discord: vi.fn(async () => true),
    log: (e) => { logs.push(e); },
    newId: () => `log-${logs.length}`,
    ...over,
  };
  return { engine: createActionEngine(deps), deps, logs, sent, counters, advance: (ms: number) => { now += ms; } };
}

const chat = (text: string, over: Partial<NormalizedChatMessage> = {}): NormalizedChatMessage =>
  ({ id: "m", provider: "twitch", channelId: "c", messageId: "m1", userId: "u1", displayName: "Anna", roles: ["everyone"], text, timestampMs: 1, ...over }) as NormalizedChatMessage;
const ev = (e: Record<string, unknown>) => ({ eventId: "e", atMs: 1, ...e }) as unknown as TwitchEvent;

describe("Befehls-Aktion", () => {
  it("läuft bei !tod, zählt und setzt den Zähler in den Chat-Text ein", async () => {
    const { engine, sent, counters, logs, deps } = setup([
      action({ steps: [{ type: "counter", name: "tode", op: "add", value: 1 }, { type: "chat", text: "Tode: {counter:tode}, {user}!" }] }),
    ]);
    const runs = await engine.runForChat(chat("!tod"));
    expect(runs).toHaveLength(1);
    expect(counters.tode).toBe(1);
    expect(sent).toEqual(["Tode: 1, Anna!"]);
    expect(logs[0]).toMatchObject({ status: "ok", trigger: "!tod" });
    expect(deps.recordRun).toHaveBeenCalledWith("a1", expect.any(Number));
    await engine.runForChat(chat("!tod", { userId: "u2" }));
    expect(sent.at(-1)).toBe("Tode: 2, Anna!");
  });

  it("ignoriert andere Nachrichten und ausgeschaltete Aktionen", async () => {
    const { engine, sent } = setup([action({ steps: [{ type: "chat", text: "x" }] }), action({ id: "a2", enabled: false, steps: [{ type: "chat", text: "y" }] })]);
    await engine.runForChat(chat("hallo"));
    await engine.runForChat(chat("!todesstern"));
    expect(sent).toEqual([]);
  });

  it("bereinigt führendes / und . im gesendeten Text (Zuschauertext darf keinen Chat-Befehl auslösen)", async () => {
    const { engine, sent } = setup([action({ steps: [{ type: "chat", text: "{text}" }] })]);
    await engine.runForChat(chat("!tod /ban jemand"));
    expect(sent).toEqual(["ban jemand"]);
  });

  it("achtet auf Rolle, Zufall und Abklingzeit", async () => {
    const mods = setup([action({ conditions: { ...DEFAULT_ACTION_CONDITIONS, userLevel: "moderator" }, steps: [{ type: "chat", text: "ok" }] })]);
    await mods.engine.runForChat(chat("!tod"));
    expect(mods.sent).toEqual([]);
    await mods.engine.runForChat(chat("!tod", { roles: ["moderator"] }));
    expect(mods.sent).toEqual(["ok"]);

    const cool = setup([action({ conditions: { ...DEFAULT_ACTION_CONDITIONS, cooldownUserSeconds: 60 }, steps: [{ type: "chat", text: "ok" }] })]);
    await cool.engine.runForChat(chat("!tod"));
    await cool.engine.runForChat(chat("!tod"));
    expect(cool.sent).toHaveLength(1);
    cool.advance(61_000);
    await cool.engine.runForChat(chat("!tod"));
    expect(cool.sent).toHaveLength(2);
    await cool.engine.runForChat(chat("!tod", { userId: "u9" }));
    expect(cool.sent).toHaveLength(3); // anderer Zuschauer, eigene Abklingzeit
  });
});

describe("Ereignis-Aktion", () => {
  it("reagiert auf Bits ab der Mindestmenge", async () => {
    const { engine, sent } = setup([
      action({ trigger: { kind: "event", event: "bits", minAmount: 100 }, steps: [{ type: "chat", text: "{user}: {amount} Bits, danke!" }] }),
    ]);
    await engine.runForEvent(ev({ subscriptionType: "channel.cheer", userId: "u", userName: "Bert", bits: 50, message: "" }));
    expect(sent).toEqual([]);
    await engine.runForEvent(ev({ subscriptionType: "channel.cheer", userId: "u", userName: "Bert", bits: 500, message: "" }));
    expect(sent).toEqual(["Bert: 500 Bits, danke!"]);
  });
});

describe("Schritte", () => {
  it("ein fehlgeschlagener Schritt bricht die Kette nicht ab und steht im Protokoll", async () => {
    const { engine, logs, deps } = setup(
      [action({ steps: [{ type: "sound", soundId: "weg" }, { type: "obs-scene", scene: "Intro" }, { type: "tts", text: "Hallo" }] })],
      { playSound: vi.fn(async () => { throw new Error("sound does not exist"); }) },
    );
    await engine.runForChat(chat("!tod"));
    expect(logs[0]?.status).toBe("partial");
    expect(logs[0]?.steps.map((s) => s.ok)).toEqual([false, true, true]);
    expect(logs[0]?.steps[0]?.detail).toMatch(/does not exist/);
    expect(deps.setScene).toHaveBeenCalledWith("Intro");
    expect(deps.speak).toHaveBeenCalled();
  });

  it("Warten pausiert die Kette, der Alert nutzt die Variablen", async () => {
    const { engine, deps } = setup([
      action({ steps: [{ type: "wait", seconds: 5 }, { type: "alert", alertKind: "follow", title: "Hi {user}", message: "" }] }),
    ]);
    await engine.runForChat(chat("!tod"));
    expect(deps.sleep).toHaveBeenCalledWith(5000);
    expect(deps.publishAlert).toHaveBeenCalledWith("follow", "Hi Anna", "", expect.objectContaining({ user: "Anna" }));
  });

  it("Discord ohne aktivierten Webhook meldet einen Fehlschlag statt zu schweigen", async () => {
    const { engine, logs } = setup([action({ steps: [{ type: "discord", text: "x" }] })], { discord: vi.fn(async () => false) });
    await engine.runForChat(chat("!tod"));
    expect(logs[0]).toMatchObject({ status: "failed" });
  });

  it("Chat-Schritte brauchen eine verbundene Chat-Leitung", async () => {
    const { engine, sent, logs } = setup([action({ steps: [{ type: "chat", text: "x" }] })], { chatConnected: () => false });
    await engine.runForChat(chat("!tod"));
    expect(sent).toEqual([]);
    expect(logs[0]?.steps[0]?.detail).toMatch(/not connected/);
  });

  it("das Chat-Budget begrenzt Nachrichten aller Aktionen", async () => {
    const { engine, sent, logs } = setup([action({ steps: Array.from({ length: CHAT_BUDGET.messages + 3 }, () => ({ type: "chat" as const, text: "x" })) })]);
    await engine.runForChat(chat("!tod"));
    expect(sent).toHaveLength(CHAT_BUDGET.messages);
    expect(logs[0]?.steps.filter((s) => !s.ok)).toHaveLength(3);
  });
});

describe("Handstart und Timer", () => {
  it("läuft von Hand auch bei ausgeschalteter Aktion und ohne Abklingzeit", async () => {
    const { engine, sent } = setup([action({ enabled: false, conditions: { ...DEFAULT_ACTION_CONDITIONS, cooldownGlobalSeconds: 999, userLevel: "broadcaster" }, steps: [{ type: "chat", text: "{user}" }] })]);
    const first = await engine.runById("a1");
    await engine.runById("a1");
    expect(first.test).toBe(true);
    expect(sent).toEqual(["TestUser", "TestUser"]);
    await expect(engine.runById("gibt-es-nicht")).rejects.toThrow(/does not exist/);
  });

  it("der Timer feuert nach dem Intervall, nur live und mit genug Chat", async () => {
    const t = action({ trigger: { kind: "timer", everyMinutes: 10, minChatMessages: 2, onlyWhenLive: true }, steps: [{ type: "chat", text: "Timer!" }] });
    const { engine, sent, advance } = setup([t]);
    await engine.tickTimers();
    advance(10 * 60_000);
    await engine.tickTimers();
    expect(sent).toEqual([]); // zu wenig Chat
    engine.noteChatMessage();
    engine.noteChatMessage();
    await engine.tickTimers();
    expect(sent).toEqual(["Timer!"]);
    await engine.tickTimers();
    expect(sent).toHaveLength(1); // neues Intervall läuft
  });

  it("Timer ruhen ohne Chat-Verbindung", async () => {
    const t = action({ trigger: { kind: "timer", everyMinutes: 1, minChatMessages: 0, onlyWhenLive: false }, steps: [{ type: "chat", text: "x" }] });
    const { engine, sent, advance } = setup([t], { chatConnected: () => false });
    advance(5 * 60_000);
    await engine.tickTimers();
    expect(sent).toEqual([]);
  });
});

describe("Serialisierung", () => {
  it("zwei schnelle Auslöser derselben Aktion laufen nacheinander, nicht verschränkt", async () => {
    const order: string[] = [];
    const { engine } = setup(
      [action({ steps: [{ type: "sound", soundId: "s" }] })],
      { playSound: vi.fn(async () => { order.push("start"); await Promise.resolve(); await Promise.resolve(); order.push("ende"); }) },
    );
    await Promise.all([engine.runForChat(chat("!tod", { userId: "u1" })), engine.runForChat(chat("!tod", { userId: "u2" }))]);
    expect(order).toEqual(["start", "ende", "start", "ende"]);
  });
});

describe("Warteschlangen sind nach Anzahl und Alter begrenzt (Audit M6)", () => {
  /** Ein Warte-Schritt, der erst auf Zuruf weiterläuft. */
  function blocked(actions: ActionDefinition[]) {
    const gates: Array<() => void> = [];
    const env = setup(actions, { sleep: () => new Promise<void>((resolve) => gates.push(resolve)) });
    const drain = async () => {
      for (let round = 0; round < 200; round += 1) {
        gates.shift()?.();
        for (let i = 0; i < 20; i += 1) await Promise.resolve();
      }
    };
    return { ...env, drain };
  }
  const slow = (patch: Partial<ActionDefinition> = {}) =>
    action({ steps: [{ type: "wait", seconds: 30 }, { type: "tts", text: "los" }], ...patch });
  const skipped = (logs: ActionRunLog[], reason: string) => logs.filter((l) => l.skipReason === reason).length;
  const flood = (engine: ReturnType<typeof setup>["engine"], count: number, text = "!tod", over: Partial<NormalizedChatMessage> = {}) =>
    Array.from({ length: count }, (_, i) => engine.runForChat(chat(text, { userId: `viewer-${i}`, ...over })));

  it("hält je Aktion nur wenige Ketten offen und protokolliert den Rest", async () => {
    const { engine, logs, deps, drain } = blocked([slow()]);
    const runs = flood(engine, 30);
    await drain();
    await Promise.all(runs);
    expect(deps.speak).toHaveBeenCalledTimes(ACTION_QUEUE.perAction);
    expect(skipped(logs, "queue-full")).toBe(30 - ACTION_QUEUE.perAction);
    // Danach ist wieder Platz.
    const again = flood(engine, 1);
    await drain();
    await Promise.all(again);
    expect(deps.speak).toHaveBeenCalledTimes(ACTION_QUEUE.perAction + 1);
  });

  it("begrenzt auch die Summe über alle Aktionen", async () => {
    const actions = Array.from({ length: 6 }, (_, i) => slow({ id: `a${i}`, trigger: { kind: "command", name: `c${i}` } }));
    const { engine, deps, drain } = blocked(actions);
    const runs = actions.flatMap((_, i) => flood(engine, ACTION_QUEUE.perAction, `!c${i}`));
    await drain();
    await Promise.all(runs);
    expect(deps.speak).toHaveBeenCalledTimes(ACTION_QUEUE.total);
  });

  it("lässt zu lange wartende Auslöser verfallen, statt sie verspätet zu starten", async () => {
    const { engine, logs, deps, drain, advance } = blocked([slow()]);
    const runs = flood(engine, 5);
    for (let i = 0; i < 20; i += 1) await Promise.resolve();
    advance(ACTION_QUEUE.maxAgeMs + 1);
    await drain();
    await Promise.all(runs);
    expect(deps.speak).toHaveBeenCalledTimes(1);
    expect(skipped(logs, "expired")).toBe(4);
  });

  it("wer ohnehin nicht darf, belegt keinen Platz", async () => {
    const { engine, logs, deps, drain } = blocked([slow({ conditions: { ...DEFAULT_ACTION_CONDITIONS, userLevel: "moderator" } })]);
    const viewers = flood(engine, 30);
    const mods = flood(engine, 2, "!tod", { roles: ["moderator"] });
    await drain();
    await Promise.all([...viewers, ...mods]);
    expect(deps.speak).toHaveBeenCalledTimes(2);
    expect(skipped(logs, "queue-full")).toBe(0);
  });

  it("wiederholte Auslöser in der Abklingzeit belegen keinen Platz", async () => {
    const { engine, deps, drain } = blocked([slow({ conditions: { ...DEFAULT_ACTION_CONDITIONS, cooldownUserSeconds: 60 } })]);
    const same = Array.from({ length: 30 }, () => engine.runForChat(chat("!tod", { userId: "spammer" })));
    const other = engine.runForChat(chat("!tod", { userId: "gast" }));
    await drain();
    await Promise.all([...same, other]);
    expect(deps.speak).toHaveBeenCalledTimes(2);
  });

  it("der Handstart wird nicht abgewiesen", async () => {
    const { engine, deps, drain } = blocked([slow()]);
    const runs = flood(engine, ACTION_QUEUE.perAction);
    const manual = engine.runById("a1");
    await drain();
    await Promise.all(runs);
    await expect(manual).resolves.toMatchObject({ status: "ok" });
    expect(deps.speak).toHaveBeenCalledTimes(ACTION_QUEUE.perAction + 1);
  });
});
