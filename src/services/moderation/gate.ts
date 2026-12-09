/**
 * Moderation vor Veröffentlichung (§12, Audit H1). Zwei getrennte Schritte:
 *
 * 1. ENTSCHEIDUNG, lokal: Regeln und Bot-Schutz. Sie fällt, bevor eine Nachricht in den Chat-Feed, ins Overlay
 *    oder in Befehle, TTS, Aktionen und Songwünsche gelangt (twitch/connection.ts, hooks/use-twitch.ts).
 * 2. MASSNAHME bei Twitch (delete/timeout/ban) im Hintergrund, ehrlich protokolliert (mod_log + Recap). Ihr
 *    Ausgang — Erfolg, Verzögerung oder Ablehnung — ändert an der Sperre nichts.
 *
 * Regel-Lesefehler und werfende Regeln überspringen die Moderation für diese Nachricht (mit Warnung, §06);
 * ein Lesefehler wird für die Regel-TTL gemerkt (Negativ-Cache, Befund 11.11.).
 */

import type { BotProtectionConfig, ModActionKind, ModerationContext, ModRule, ModViolation, NormalizedChatMessage } from "@cactus/contracts";
import { recordRecapEventSafely } from "@/services/community/recap";
import { moderationService } from "@/services/moderation";
import { twitchApi } from "@/services/twitch/api";
import { isSyntheticMessageId } from "@/services/twitch/normalize";

const RULES_TTL_MS = 10_000;
const DEFAULT_TIMEOUT_SECONDS = 600;

export interface ModerationDecision {
  /** Schärfste Aktion der verletzten Regeln, vor einer Eskalation. */
  action: ModActionKind;
  timeoutSeconds: number;
  reason: string;
}

let rulesCache: { rules: ModRule[]; atMs: number } | null = null;
/**
 * Negativ-Cache (Befund 11.11.): derselbe Lesefehler wird für RULES_TTL_MS
 * gemerkt. Ohne ihn blieb `rulesCache` nach einem Fehler null und JEDER
 * Chat-Treffer löste erneut `moderationService.loadRules()` (settingsRepo.
 * getAll) aus — ein Read-Sturm bei defektem Settings-Key. Es wird dabei nichts
 * erfunden: der Fehler wird unverändert weitergeworfen, die Moderation bleibt
 * für diese Nachricht übersprungen (§06).
 */
let rulesErrorCache: { error: unknown; atMs: number } | null = null;
let botProtectionCache: { config: BotProtectionConfig; atMs: number } | null = null;
/**
 * Laufende Reads: Alle Nachrichten, die währenddessen eintreffen, warten auf denselben. Sonst läse jede Zeile
 * eines Pakets einzeln, die Antworten kämen nacheinander und die Oberfläche zeichnete je Nachricht neu.
 */
let rulesInFlight: Promise<ModRule[]> | null = null;
let botProtectionInFlight: Promise<BotProtectionConfig | null> | null = null;
/** Zählt Invalidierungen: Ein Read, der davor begann, füllt den Speicher nicht mehr. */
let cacheGeneration = 0;

function warn(scope: string, err: unknown): void {
  console.warn(scope, err instanceof Error ? err.message : String(err));
}

async function readRules(): Promise<ModRule[]> {
  const generation = cacheGeneration;
  const atMs = Date.now();
  try {
    const rules = await moderationService.loadRules(); // wirft bei defekten Regeln
    if (generation === cacheGeneration) {
      rulesCache = { rules, atMs };
      rulesErrorCache = null;
    }
    return rules;
  } catch (err) {
    if (generation === cacheGeneration) rulesErrorCache = { error: err, atMs };
    throw err;
  }
}

function getRulesCached(): Promise<ModRule[]> {
  const now = Date.now();
  if (rulesCache !== null && now - rulesCache.atMs < RULES_TTL_MS) return Promise.resolve(rulesCache.rules);
  if (rulesErrorCache !== null && now - rulesErrorCache.atMs < RULES_TTL_MS) {
    return Promise.reject(rulesErrorCache.error); // derselbe Fehler, ohne erneuten Read
  }
  if (rulesInFlight === null) {
    const read = readRules().finally(() => {
      if (rulesInFlight === read) rulesInFlight = null;
    });
    rulesInFlight = read;
  }
  return rulesInFlight;
}

async function readBotProtection(): Promise<BotProtectionConfig | null> {
  const generation = cacheGeneration;
  const atMs = Date.now();
  try {
    const config = await moderationService.loadBotProtection();
    if (generation === cacheGeneration) botProtectionCache = { config, atMs };
    return config;
  } catch (err) {
    warn("[moderation] bot-protection config unreadable:", err);
    return null;
  }
}

function getBotProtectionCached(): Promise<BotProtectionConfig | null> {
  if (typeof moderationService.loadBotProtection !== "function") return Promise.resolve(null);
  if (botProtectionCache !== null && Date.now() - botProtectionCache.atMs < RULES_TTL_MS) {
    return Promise.resolve(botProtectionCache.config);
  }
  if (botProtectionInFlight === null) {
    const read = readBotProtection().finally(() => {
      if (botProtectionInFlight === read) botProtectionInFlight = null;
    });
    botProtectionInFlight = read;
  }
  return botProtectionInFlight;
}

/** Nach Regel-Änderung (ModerationPage) — TTL überbrückt maximal 10 s. */
export function invalidateRulesCache(): void {
  cacheGeneration += 1;
  rulesCache = null;
  // Auch den Negativ-Cache verwerfen: eine reparierte Regel-Liste soll sofort
  // wieder gelesen werden, nicht erst nach Ablauf der Fehler-TTL.
  rulesErrorCache = null;
  botProtectionCache = null;
  rulesInFlight = null;
  botProtectionInFlight = null;
}

/** Der Text ohne die Bereiche, in denen Twitch den Titel eines GIFs eingesetzt hat (Codepunkte). */
function withoutGifs(text: string, gifs: NonNullable<NormalizedChatMessage["gifs"]>): string {
  return Array.from(text).filter((_char, index) => !gifs.some((gif) => index >= gif.start && index <= gif.end)).join("");
}

function contextOf(msg: NormalizedChatMessage): ModerationContext {
  return {
    ...(msg.gifs ? { typedText: withoutGifs(msg.text, msg.gifs) } : {}),
    messageId: msg.messageId,
    userId: msg.userId,
    displayName: msg.displayName,
    roles: msg.roles,
    channelId: msg.channelId,
    provider: msg.provider,
    text: msg.text,
  };
}

/** Lokale Entscheidung; `null` = freigegeben. Wirft nie und ruft keine Moderationsaktion auf. */
export async function decideChatModeration(msg: NormalizedChatMessage): Promise<ModerationDecision | null> {
  let rules: ModRule[];
  try {
    rules = await getRulesCached();
  } catch (err) {
    warn("[moderation] rules unreadable — moderation skipped for this message:", err);
    return null;
  }

  let violations: ModViolation[] = [];
  if (rules.length > 0) {
    try {
      violations = moderationService.evaluate({ ...contextOf(msg), emoteCount: msg.emotes?.length ?? 0 }, rules);
    } catch (err) {
      // Eine Regel, deren Auswertung wirft, darf NIE die ganze Nachrichten-
      // Pipeline (Befehle/TTS/!sr/Community) mitreißen: Moderation wird für
      // diese Nachricht übersprungen und ehrlich gewarnt (§06).
      warn("[moderation] evaluation failed — moderation skipped for this message:", err);
      return null;
    }
  }

  if (msg.provider === "twitch" && typeof moderationService.evaluateBotBurst === "function") {
    const botCfg = await getBotProtectionCached();
    if (botCfg !== null && botCfg.enabled) {
      try {
        const botViolation = await moderationService.evaluateBotBurst(contextOf(msg), botCfg);
        if (botViolation !== null) violations = [...violations, botViolation];
      } catch (err) {
        warn("[moderation] bot protection failed for this message:", err);
      }
    }
  }
  if (violations.length === 0) return null;

  const action: ModActionKind = violations.some((v) => v.action === "ban")
    ? "ban"
    : violations.some((v) => v.action === "timeout")
      ? "timeout"
      : "delete";
  const first = violations.find((v) => v.action === action);
  return {
    action,
    timeoutSeconds: first?.timeoutSeconds ?? DEFAULT_TIMEOUT_SECONDS,
    reason: first?.reason ?? action,
  };
}

/** Führt die Maßnahme bei Twitch aus und protokolliert Erfolg oder Fehlergrund. Rückgabe: Erfolg. */
export async function enforceChatModeration(msg: NormalizedChatMessage, decision: ModerationDecision): Promise<boolean> {
  // Eskalationsleiter (optional): Wiederholungstäter bekommen eine schärfere Maßnahme als die Regel allein.
  let { action, timeoutSeconds } = decision;
  try {
    const ladder = await moderationService.loadEscalation();
    const stepped = moderationService.applyEscalation(
      { provider: msg.provider, channelId: msg.channelId, userId: msg.userId },
      { action: decision.action, timeoutSeconds },
      ladder,
    );
    action = stepped.action;
    timeoutSeconds = stepped.timeoutSeconds ?? timeoutSeconds;
  } catch (err) {
    warn("[moderation] escalation unavailable — using the rule's own action:", err);
  }

  let success = false;
  let error: string | undefined;
  try {
    if (action === "ban") {
      await twitchApi.banUser(msg.userId, decision.reason);
    } else if (action === "timeout") {
      await twitchApi.timeoutUser(msg.userId, timeoutSeconds, decision.reason);
    } else if (isSyntheticMessageId(msg.messageId)) {
      // Ohne Provider-ID ist ein Helix-Delete ein garantierter 400er. Ehrlich
      // als nicht ausführbar protokollieren statt als „Aktion fehlgeschlagen"
      // mit irreführender Fehlermeldung (Befund 11.11.).
      throw new Error("message is not deletable — no provider message id");
    } else {
      await twitchApi.deleteChatMessage(msg.messageId);
    }
    success = true;
  } catch (err) {
    error = err instanceof Error ? err.message : String(err);
  }

  // Verlauf + Recap sind Sekundärpfade: ihr Scheitern ändert nichts am
  // Aktionsergebnis (§06) — Warnung statt Wurf.
  try {
    await moderationService.recordAction({
      displayName: msg.displayName,
      action,
      success,
      ...(error !== undefined ? { error } : {}),
    });
  } catch (err) {
    warn("[moderation] mod log write failed:", err);
  }
  await recordRecapEventSafely({
    kind: "mod-action",
    action,
    targetUserId: msg.userId,
    success,
    atMs: Date.now(),
  });
  return success;
}

/** Darf diese Chat-Nachricht sichtbar und verarbeitet werden? Eine Sperre startet die Maßnahme im Hintergrund. */
export async function screenChatMessage(msg: NormalizedChatMessage): Promise<boolean> {
  const decision = await decideChatModeration(msg);
  if (decision === null) return true;
  void enforceChatModeration(msg, decision).catch((err: unknown) => warn("[moderation] action failed:", err));
  return false;
}

/**
 * Zuschauertext, der nicht als Chatzeile kommt (EventSub: Cheer, Reward-Eingabe, Resub-Nachricht): dieselben
 * Regeln, aber ohne Maßnahme bei Twitch und ohne den Wiederholungszähler — die Chatzeile desselben Beitrags
 * läuft ohnehin durch `screenChatMessage`. EventSub nennt keine Rollen, daher gilt „everyone".
 */
export async function isViewerTextAllowed(
  viewer: { userId: string; displayName: string },
  text: string,
): Promise<boolean> {
  if (text.trim() === "") return true;
  try {
    const rules = await getRulesCached();
    return (
      moderationService.evaluateText(
        { ...viewer, messageId: "event", channelId: "event", provider: "twitch", roles: ["everyone"], text },
        rules,
      ).length === 0
    );
  } catch (err) {
    warn("[moderation] rules unavailable — event text not checked:", err);
    return true;
  }
}
