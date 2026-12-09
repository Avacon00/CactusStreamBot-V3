/**
 * Aktions-Engine: führt Auslöser → Bedingungen → Schritte aus.
 *
 * Alle Außenwelt-Zugriffe (Chat, Sound, OBS, Zähler, Zeit, Zufall …) kommen über `ActionDeps`, damit die Engine
 * ohne Twitch und OBS testbar bleibt. Die echten Abhängigkeiten stehen in `deps.ts`.
 *
 * Sicherheitsregeln:
 * - Jeder Schritt fängt seine Fehler; ein Fehler bricht die Kette nicht ab, steht aber rot im Protokoll.
 * - Je Aktion läuft immer nur eine Kette gleichzeitig (Schlüsselsperre); ein zweiter Auslöser wartet.
 * - Wartende Auslöser sind nach Anzahl und Alter begrenzt (`ACTION_QUEUE`); wer nicht darf, wartet gar nicht erst.
 * - Chat-Texte gehen durch `neutralizeCommandPrefix`; für alle Aktionen zusammen gilt ein Chat-Budget.
 * - Es gibt keinen „Aktion starten“-Schritt: Ketten können sich nicht gegenseitig auslösen.
 */

import {
  ACTION_LIMITS,
  type ActionDefinition,
  type ActionStep,
  type AlertKind,
  type ChatRole,
  type CounterOp,
  type NormalizedChatMessage,
  type TwitchEvent,
} from "@cactus/contracts";
import {
  canRunAction,
  counterNamesIn,
  matchCommandTrigger,
  matchEventTrigger,
  renderTemplate,
  resolveCounterPlaceholders,
  timerActionDue,
  type ActionContext,
  type ActionDenyReason,
} from "@cactus/core";
import { setBounded } from "@/lib/bounded-map";
import { createKeyedLock, neutralizeCommandPrefix } from "@/services/chat/outgoing";

export interface ActionStepResult {
  type: ActionStep["type"];
  ok: boolean;
  /** Kurzer Hinweis bei Fehlern oder Besonderheiten (z. B. neuer Zählerwert). */
  detail?: string;
}

type ActionRunStatus = "ok" | "partial" | "failed" | "skipped";

export interface ActionRunLog {
  id: string;
  actionId: string;
  actionName: string;
  /** Lesbarer Auslöser, z. B. „!tod“, „bits“, „timer“, „manuell“. */
  trigger: string;
  startedAtMs: number;
  durationMs: number;
  status: ActionRunStatus;
  test: boolean;
  /** Bei `skipped`: warum die Aktion nicht lief. */
  skipReason?: ActionDenyReason | "disabled" | "queue-full" | "expired";
  steps: ActionStepResult[];
}

export interface ActionDeps {
  nowMs(): number;
  rng(): number;
  sleep(ms: number): Promise<void>;
  isLive(): boolean;
  chatConnected(): boolean;
  loadActions(): Promise<ActionDefinition[]>;
  recordRun(actionId: string, atMs: number): Promise<void>;
  countersGet(names: readonly string[]): Promise<Record<string, number>>;
  countersApply(name: string, op: CounterOp, value: number): Promise<number>;
  /** Variablen für `{user}`, `{followage}`, `{uptime}` … passend zu den Texten der Aktion. */
  buildVars(ctx: ActionContext, texts: readonly string[]): Promise<Record<string, string | number | null | undefined>>;
  sendChat(text: string): void;
  playSound(soundId: string): Promise<void>;
  publishAlert(kind: AlertKind, title: string, message: string, values: Record<string, string | number | undefined>): Promise<void>;
  setScene(name: string): Promise<void>;
  speak(text: string, requestedBy: { userId: string; displayName: string } | undefined): void;
  discord(text: string): Promise<boolean>;
  log(entry: ActionRunLog): void;
  newId(): string;
}

/** Höchstens so viele Chat-Nachrichten aller Aktionen innerhalb des Fensters. */
export const CHAT_BUDGET = { messages: 6, windowMs: 30_000 } as const;
const MAX_TRACKED_USERS = 500;
/** Offene Ketten (laufend oder wartend) je Aktion und insgesamt; Älteres verfällt, statt verspätet zu laufen (Audit M6). */
export const ACTION_QUEUE = { perAction: 10, total: 40, maxAgeMs: 120_000 } as const;

export interface RunOptions {
  /** Von Hand (Test-Knopf, Stream Deck): Rolle, Zufall und Abklingzeit gelten nicht. */
  manual?: boolean;
  triggerLabel?: string;
  roles?: ChatRole[];
}

const SAMPLE_CONTEXT: ActionContext = { user: "TestUser", userId: "test-user", amount: 100, reward: "Test-Belohnung", text: "Testtext" };

export function createActionEngine(deps: ActionDeps) {
  const lock = createKeyedLock();
  const lastRunByUser = new Map<string, Map<string, number>>();
  const lastRunGlobal = new Map<string, number>();
  const timerLastRun = new Map<string, number>();
  const chatSince = new Map<string, number>();
  const chatSendTimes: number[] = [];
  /** Auslöser, die auf ihre Kette warten (Zuschauer-IDs je Aktion), und offene Ketten je Aktion. */
  const waiting = new Map<string, string[]>();
  const open = new Map<string, number>();
  let openTotal = 0;
  const startedAtMs = deps.nowMs();
  let cache: { at: number; actions: ActionDefinition[] } | null = null;

  async function actions(): Promise<ActionDefinition[]> {
    const now = deps.nowMs();
    if (cache !== null && now - cache.at < 5_000) return cache.actions;
    const loaded = await deps.loadActions();
    cache = { at: now, actions: loaded };
    return loaded;
  }

  function takeChatBudget(): boolean {
    const now = deps.nowMs();
    while (chatSendTimes.length > 0 && now - (chatSendTimes[0] ?? 0) >= CHAT_BUDGET.windowMs) chatSendTimes.shift();
    if (chatSendTimes.length >= CHAT_BUDGET.messages) return false;
    chatSendTimes.push(now);
    return true;
  }

  /** `{counter:…}` und Variablen in einen Text einsetzen. */
  async function fill(template: string, vars: Record<string, string | number | null | undefined>): Promise<string> {
    const names = counterNamesIn(template);
    const counters = names.length > 0 ? await deps.countersGet(names) : {};
    return renderTemplate(resolveCounterPlaceholders(template, counters), vars, { maxOutputChars: ACTION_LIMITS.textLength });
  }

  async function runStep(step: ActionStep, ctx: ActionContext, vars: Record<string, string | number | null | undefined>): Promise<ActionStepResult> {
    try {
      switch (step.type) {
        case "chat": {
          if (!deps.chatConnected()) return { type: step.type, ok: false, detail: "chat not connected" };
          if (!takeChatBudget()) return { type: step.type, ok: false, detail: "chat budget used up" };
          deps.sendChat(neutralizeCommandPrefix(await fill(step.text, vars)));
          return { type: step.type, ok: true };
        }
        case "sound":
          await deps.playSound(step.soundId);
          return { type: step.type, ok: true };
        case "alert": {
          const title = await fill(step.title, vars);
          const message = step.message === "" ? "" : await fill(step.message, vars);
          await deps.publishAlert(step.alertKind, title, message, { user: ctx.user, amount: ctx.amount, reward: ctx.reward, message: ctx.text });
          return { type: step.type, ok: true };
        }
        case "obs-scene":
          await deps.setScene(step.scene);
          return { type: step.type, ok: true };
        case "tts":
          deps.speak(await fill(step.text, vars), ctx.userId ? { userId: ctx.userId, displayName: ctx.user } : undefined);
          return { type: step.type, ok: true };
        case "counter": {
          const value = await deps.countersApply(step.name, step.op, step.value);
          return { type: step.type, ok: true, detail: `${step.name} = ${value}` };
        }
        case "wait":
          await deps.sleep(step.seconds * 1000);
          return { type: step.type, ok: true };
        case "discord": {
          const sent = await deps.discord(await fill(step.text, vars));
          return sent ? { type: step.type, ok: true } : { type: step.type, ok: false, detail: "discord disabled or not selected" };
        }
      }
    } catch (err) {
      return { type: step.type, ok: false, detail: err instanceof Error ? err.message : String(err) };
    }
  }

  /** Kette ausführen (ohne Bedingungsprüfung) und protokollieren. */
  async function execute(action: ActionDefinition, ctx: ActionContext, label: string, test: boolean): Promise<ActionRunLog> {
    const started = deps.nowMs();
    const steps: ActionStepResult[] = [];
    try {
      const vars = await deps.buildVars(ctx, action.steps.flatMap(stepTexts));
      for (const step of action.steps) steps.push(await runStep(step, ctx, vars));
    } catch (err) {
      steps.push({ type: action.steps[0]?.type ?? "chat", ok: false, detail: err instanceof Error ? err.message : String(err) });
    }
    const failed = steps.filter((s) => !s.ok).length;
    const entry: ActionRunLog = {
      id: deps.newId(),
      actionId: action.id,
      actionName: action.name,
      trigger: label,
      startedAtMs: started,
      durationMs: Math.max(0, deps.nowMs() - started),
      status: failed === 0 ? "ok" : failed === steps.length ? "failed" : "partial",
      test,
      steps,
    };
    deps.log(entry);
    try {
      await deps.recordRun(action.id, started);
    } catch {
      /* Zähler in der Datenbank sind nachrangig: ein Fehler hier ändert nichts am Lauf */
    }
    return entry;
  }

  function skip(action: ActionDefinition, label: string, reason: ActionRunLog["skipReason"], test: boolean): ActionRunLog | null {
    // Nur sichtbare Gründe protokollieren: ein nicht zutreffender Zufall oder eine Abklingzeit wäre reines Rauschen.
    if (reason === "chance" || reason === "cooldown-user" || reason === "cooldown-global" || reason === "level") return null;
    const entry: ActionRunLog = {
      id: deps.newId(),
      actionId: action.id,
      actionName: action.name,
      trigger: label,
      startedAtMs: deps.nowMs(),
      durationMs: 0,
      status: "skipped",
      test,
      skipReason: reason,
      steps: [],
    };
    deps.log(entry);
    return entry;
  }

  function gate(action: ActionDefinition, ctx: ActionContext, options: RunOptions, chancePercent = action.conditions.chancePercent) {
    return canRunAction({
      conditions: { ...action.conditions, chancePercent },
      senderRoles: options.roles,
      triggerKind: action.trigger.kind,
      userId: ctx.userId,
      isLive: deps.isLive(),
      nowMs: deps.nowMs(),
      rng: deps.rng,
      lastRunByUserMs: Object.fromEntries(lastRunByUser.get(action.id) ?? []),
      lastRunGlobalMs: lastRunGlobal.get(action.id) ?? null,
      manual: options.manual === true,
    });
  }

  /** Darf dieser Auslöser sich anstellen? Liefert sonst den Grund. Der Zufall entscheidet erst beim Start. */
  function queueRefusal(action: ActionDefinition, ctx: ActionContext, options: RunOptions): ActionRunLog["skipReason"] {
    const early = gate(action, ctx, options, 100);
    if (!early.allowed) return early.reason;
    // Ein wartender Lauf vermerkt seine Abklingzeit erst beim Start: bis dahin gilt sie schon als belegt.
    const ahead = waiting.get(action.id) ?? [];
    if (action.conditions.cooldownGlobalSeconds > 0 && ahead.length > 0) return "cooldown-global";
    if (action.conditions.cooldownUserSeconds > 0 && ahead.includes(ctx.userId)) return "cooldown-user";
    if ((open.get(action.id) ?? 0) >= ACTION_QUEUE.perAction || openTotal >= ACTION_QUEUE.total) return "queue-full";
    return undefined;
  }

  function leaveWaiting(actionId: string, userId: string): void {
    const ahead = waiting.get(actionId);
    const index = ahead?.indexOf(userId) ?? -1;
    if (index >= 0) ahead?.splice(index, 1);
  }

  /**
   * Eine Aktion für einen Auslöser versuchen: Bedingungen prüfen, anstellen, Abklingzeit vermerken, Kette ausführen.
   * Gibt das Protokoll zurück, oder null, wenn eine Bedingung (still) nicht erfüllt war.
   */
  async function attempt(action: ActionDefinition, ctx: ActionContext, options: RunOptions): Promise<ActionRunLog | null> {
    const label = options.triggerLabel ?? action.trigger.kind;
    const manual = options.manual === true;
    if (!action.enabled && !manual) return skip(action, label, "disabled", false);
    if (!manual) {
      const refusal = queueRefusal(action, ctx, options);
      if (refusal !== undefined) return skip(action, label, refusal, false);
      waiting.set(action.id, [...(waiting.get(action.id) ?? []), ctx.userId]);
      open.set(action.id, (open.get(action.id) ?? 0) + 1);
      openTotal += 1;
    }
    const queuedAtMs = deps.nowMs();
    try {
      return await lock(action.id, async () => {
        if (!manual) leaveWaiting(action.id, ctx.userId);
        const now = deps.nowMs();
        if (!manual && now - queuedAtMs > ACTION_QUEUE.maxAgeMs) return skip(action, label, "expired", false);
        const decision = gate(action, ctx, options);
        if (!decision.allowed) return skip(action, label, decision.reason, manual);
        if (!manual) {
          lastRunGlobal.set(action.id, now);
          let perUser = lastRunByUser.get(action.id);
          if (perUser === undefined) {
            perUser = new Map();
            lastRunByUser.set(action.id, perUser);
          }
          setBounded(perUser, ctx.userId, now, MAX_TRACKED_USERS);
        }
        return execute(action, ctx, label, manual);
      });
    } finally {
      if (!manual) {
        open.set(action.id, (open.get(action.id) ?? 1) - 1);
        openTotal -= 1;
      }
    }
  }

  return {
    /** Chat-Nachricht: startet passende Befehls-Aktionen (kehrt zurück, sobald sie laufen; Fehler bleiben intern). */
    async runForChat(msg: NormalizedChatMessage): Promise<ActionRunLog[]> {
      const all = await actions();
      const runs: Array<Promise<ActionRunLog | null>> = [];
      for (const action of all) {
        if (!action.enabled || action.trigger.kind !== "command") continue;
        const match = matchCommandTrigger(msg.text, action.trigger.name);
        if (match === null) continue;
        const ctx: ActionContext = { user: msg.displayName, userId: msg.userId, text: match.args };
        runs.push(attempt(action, ctx, { roles: msg.roles, triggerLabel: `!${action.trigger.name}` }));
      }
      return (await Promise.all(runs)).filter((r): r is ActionRunLog => r !== null);
    },

    /** Twitch-Ereignis: startet passende Ereignis-Aktionen. */
    async runForEvent(event: TwitchEvent): Promise<ActionRunLog[]> {
      const all = await actions();
      const runs: Array<Promise<ActionRunLog | null>> = [];
      for (const action of all) {
        if (!action.enabled || action.trigger.kind !== "event") continue;
        const ctx = matchEventTrigger(action.trigger, event);
        if (ctx === null) continue;
        runs.push(attempt(action, ctx, { triggerLabel: action.trigger.event }));
      }
      return (await Promise.all(runs)).filter((r): r is ActionRunLog => r !== null);
    },

    /** Zählt eine Chat-Nachricht für Timer-Aktionen mit Mindestaktivität. */
    noteChatMessage(): void {
      for (const [id, n] of chatSince) chatSince.set(id, n + 1);
    },

    /** Ein Takt der Timer-Aktionen (wird alle paar Sekunden aufgerufen). */
    async tickTimers(): Promise<ActionRunLog[]> {
      if (!deps.chatConnected()) return [];
      const all = await actions();
      const runs: Array<Promise<ActionRunLog | null>> = [];
      for (const action of all) {
        if (!action.enabled || action.trigger.kind !== "timer") continue;
        if (!chatSince.has(action.id)) chatSince.set(action.id, 0);
        const now = deps.nowMs();
        const decision = timerActionDue(action.trigger, {
          nowMs: now,
          lastRunAtMs: timerLastRun.get(action.id) ?? null,
          anchorMs: startedAtMs,
          chatMessagesSinceLastRun: chatSince.get(action.id) ?? 0,
          isLive: deps.isLive(),
        });
        if (!decision.due) continue;
        timerLastRun.set(action.id, now);
        chatSince.set(action.id, 0);
        runs.push(attempt(action, { user: "", userId: "" }, { triggerLabel: "timer" }));
      }
      return (await Promise.all(runs)).filter((r): r is ActionRunLog => r !== null);
    },

    /** Von Hand starten (Test-Knopf, Stream Deck). Läuft wirklich, auch wenn die Aktion ausgeschaltet ist. */
    async runById(id: string, ctx: ActionContext = SAMPLE_CONTEXT): Promise<ActionRunLog> {
      cache = null; // frisch lesen: der Nutzer hat die Aktion eben vielleicht geändert
      const action = (await actions()).find((a) => a.id === id);
      if (action === undefined) throw new Error(`action "${id}" does not exist`);
      const result = await attempt(action, ctx, { manual: true, triggerLabel: "manual" });
      if (result === null) throw new Error("action did not run");
      return result;
    },

    /** Nach dem Speichern: Liste beim nächsten Auslöser neu lesen. */
    invalidate(): void {
      cache = null;
    },
  };
}

/** Alle Texte eines Schritts (für die Variablensuche). */
function stepTexts(step: ActionStep): string[] {
  switch (step.type) {
    case "chat":
    case "tts":
    case "discord":
      return [step.text];
    case "alert":
      return [step.title, step.message];
    default:
      return [];
  }
}
