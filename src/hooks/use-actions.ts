/**
 * Aktions-Laufzeit (Hooks-Schicht): verbindet die Engine mit der App.
 *
 * Wie bei Befehlen und TTS ist das KEIN eigener Hook, sondern eine Reihe von Funktionen, die der Twitch-Orchestrator
 * (`use-twitch.ts`) an festen Stellen aufruft. Die Aufrufe warten nicht auf das Ende der Ketten (eine Kette darf
 * „warten“, ohne den Chat anzuhalten); Fehler bleiben in der Engine und im Protokoll.
 */

import type { AlertKind, NormalizedChatMessage, TwitchEvent } from "@cactus/contracts";
import type { ActionContext } from "@cactus/core";
import { createActionEngine, type ActionDeps, type ActionRunLog } from "@/services/actions/engine";
import { actionsRepo } from "@/services/database/repositories/actions";
import { countersRepo } from "@/services/database/repositories/counters";
import { loyaltyRepo } from "@/services/database";
import { soundsRepo } from "@/services/database/repositories/sounds";
import { discordService } from "@/services/discord";
import { obsClient } from "@/services/obs/client";
import { soundboardService } from "@/services/soundboard";
import { ttsService } from "@/services/tts";
import { twitchAuth } from "@/services/twitch/auth";
import { twitchChat } from "@/services/twitch/chat";
import { useActionLogStore } from "@/stores/useActionLogStore";
import { useConnectionStore } from "@/stores/useConnectionStore";
import { formatUptime, lookupFollowage, streamTemplateVars, targetUserName } from "./use-commands";
import { publishAlertNow } from "./use-overlays";
import { runtimeStrings } from "./runtime-strings";
import { isStreamLive, streamUptimeMs } from "./stream-state";

const TIMER_TICK_MS = 15_000;

/** Variablen für die Texte einer Kette; teure Abfragen (Twitch, Punkte) nur, wenn der Text sie braucht. */
async function buildVars(ctx: ActionContext, texts: readonly string[]): Promise<Record<string, string | number | null | undefined>> {
  const all = texts.join("\n");
  const uses = (name: string): boolean => all.includes(`{${name}}`);
  const text = ctx.text ?? "";
  const vars: Record<string, string | number | null | undefined> = {
    user: ctx.user,
    text,
    touser: targetUserName(text, ctx.user),
    amount: ctx.amount,
    reward: ctx.reward,
    random: 1 + Math.floor(Math.random() * 100),
  };
  const uptimeMs = streamUptimeMs();
  if (uptimeMs !== null) vars.uptime = formatUptime(uptimeMs);
  if (uses("channel")) {
    try {
      vars.channel = (await twitchAuth.loadConfig()).channelName;
    } catch {
      /* bleibt als Platzhalter stehen */
    }
  }
  if (uses("game") || uses("title") || uses("viewers")) {
    const info = await streamTemplateVars(all);
    if (info.game) vars.game = info.game;
    if (info.title) vars.title = info.title;
    if (info.viewers !== undefined) vars.viewers = info.viewers;
  }
  if (uses("followage") && ctx.userId) {
    const result = await lookupFollowage(ctx.userId, runtimeStrings());
    vars.followage = result.kind === "ok" ? result.text : "—";
  }
  if (uses("points") && ctx.userId) {
    const account = await loyaltyRepo.getAccount(ctx.userId).catch(() => null);
    vars.points = account?.points ?? 0;
  }
  return vars;
}

const realDeps: ActionDeps = {
  nowMs: () => Date.now(),
  rng: () => Math.random(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  isLive: isStreamLive,
  chatConnected: () => useConnectionStore.getState().twitch.chat.state === "connected",
  loadActions: () => actionsRepo.list(),
  recordRun: (id, at) => actionsRepo.recordRun(id, at),
  countersGet: (names) => countersRepo.getMany(names),
  countersApply: (name, op, value) => countersRepo.apply(name, op, value),
  buildVars,
  sendChat: (text) => twitchChat.send(text),
  async playSound(soundId) {
    const sound = await soundsRepo.get(soundId);
    if (sound === null) throw new Error("sound does not exist (deleted?)");
    if (!sound.enabled) throw new Error("sound is switched off");
    await soundboardService.play(sound);
  },
  async publishAlert(kind: AlertKind, title, message, values) {
    await publishAlertNow(kind, title, message, values);
  },
  setScene: (name) => obsClient.setCurrentScene(name),
  speak(text, requestedBy) {
    ttsService.enqueue({ text, source: "action", ...(requestedBy ? { requestedBy } : {}) });
  },
  discord: (text) => discordService.notify("action", text),
  log: (entry) => useActionLogStore.getState().push(entry),
  newId: () => crypto.randomUUID(),
};

const engine = createActionEngine(realDeps);

/** Chat-Nachricht an die Aktionen (Befehls-Auslöser) und Chat-Zähler für Timer. */
export function runActionsForChatMessage(msg: NormalizedChatMessage): void {
  engine.noteChatMessage();
  void engine.runForChat(msg).catch((err: unknown) => console.warn("[actions] chat dispatch failed:", err));
}

/** Twitch-Ereignis an die Aktionen (Ereignis-Auslöser). */
export function runActionsForTwitchEvent(event: TwitchEvent): void {
  void engine.runForEvent(event).catch((err: unknown) => console.warn("[actions] event dispatch failed:", err));
}

/** „Testen“ in der App: läuft wirklich, aber mit Beispielwerten. Wirft, wenn es die Aktion nicht gibt. */
export function runActionManually(id: string): Promise<ActionRunLog> {
  return engine.runById(id);
}

/**
 * Stream-Deck-Taste und Tastenkürzel: eine echte Auslösung ohne Zuschauer. `{user}` ist der eigene Kanal; die
 * Beispielwerte des Tests landeten sonst im Chat („Danke TestUser“, Live-Probe 08.12.2026).
 */
export async function runActionFromKey(id: string): Promise<ActionRunLog> {
  const { channelName } = await twitchAuth.loadConfig();
  return engine.runById(id, { user: channelName, userId: "", text: "" });
}

/** Nach dem Speichern einer Aktion: die Engine liest die Liste neu. */
export function invalidateActionsCache(): void {
  engine.invalidate();
}

let timerHandle: ReturnType<typeof setInterval> | null = null;

/** Timer-Aktionen starten; gibt die Stop-Funktion zurück (Modul-Guard gegen Doppelstart). */
export function startActionTimers(): () => void {
  timerHandle ??= setInterval(() => {
    void engine.tickTimers().catch((err: unknown) => console.warn("[actions] timer tick failed:", err));
  }, TIMER_TICK_MS);
  return () => {
    if (timerHandle !== null) clearInterval(timerHandle);
    timerHandle = null;
  };
}

