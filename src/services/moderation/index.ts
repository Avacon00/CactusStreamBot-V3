/**
 * moderationService (§12): Regeln, Testlauf, Verlauf.
 * - Regeln liegen als JSON unter dem registrierten Settings-Key
 *   "moderation.rules" (§10) — kein eigener Speicher.
 * - `testRules` ist SYNCHRON (ModerationPage Test-Tab) und nutzt die reine
 *   core-Auswertung `evaluateMessage`. Der Test-Tab führt KEINE echten
 *   Aktionen aus; der Kontext ist als Test gekennzeichnet (synthetische IDs).
 * - `saveRules` liefert boolean und wirft NIE (die Seite ruft ohne try/catch
 *   auf; Fehler → Toast "Speichern fehlgeschlagen", Entwurf bleibt, §06).
 * - Der Verlauf (mod_log) hält Ehrlichkeit über Provider-Aktionen: Erfolg
 *   UND Fehlergrund werden persistiert — eine lokale Regel-Empfehlung ist
 *   keine Garantie für einen gelungenen Eingriff (§12).
 */

import {
  DEFAULT_ESCALATION,
  DEFAULT_LINK_PERMIT_SECONDS,
  type BotProtectionConfig,
  type ChatRole,
  type EscalationConfig,
  type EscalationStep,
  type ModActionKind,
  type ModLogEntry,
  type ModRule,
  type ModRuleKind,
  type ModRuleParams,
  type ModViolation,
  type ModerationContext,
  type SettingsValue,
} from "@cactus/contracts";
import { escalate, evaluateMessage, type ModAction } from "@cactus/core";
import { setBounded } from "@/lib/bounded-map";
import { getDb, newId } from "@/services/database";
import { settingsRepo } from "@/services/database/repositories/settings";
import { getTwitchAccountCreationTimes } from "@/services/twitch/user-age";

const RULES_KEY = "moderation.rules";
const BOT_PROTECTION_KEY = "moderation.botProtection";
const ESCALATION_KEY = "moderation.escalation";
const PERMIT_SECONDS_KEY = "moderation.linkPermitSeconds";

export const DEFAULT_BOT_PROTECTION: BotProtectionConfig = {
  enabled: false,
  windowSeconds: 15,
  minUniqueUsers: 4,
  action: "timeout",
  timeoutSeconds: 600,
};

interface BurstSample {
  userId: string;
  atMs: number;
  text: string;
}

const MAX_BURST_CHANNELS = 32;
// Keep one channel's candidate set within a single Helix Get Users batch.
const MAX_BURST_SAMPLES = 100;
const MAX_MESSAGE_LENGTH = 1024;
// Exact comparisons can use the full message. Bound the edit-distance matrix separately.
const MAX_SIMILARITY_LENGTH = 256;
const DAY_MS = 86_400_000;
const burstTracker = new Map<string, BurstSample[]>();

export function resetBotBurstTracker(): void {
  burstTracker.clear();
}

/** Compare against the current message using normalized Levenshtein distance. */
function matchesBurstText(text: string, sample: string, threshold: number): boolean {
  if (text === sample) return true;
  const longest = Math.max(text.length, sample.length);
  if (threshold >= 100 || longest > MAX_SIMILARITY_LENGTH) return false;
  const maxEdits = Math.floor(longest * (100 - threshold) / 100);
  if (maxEdits === 0 || Math.abs(text.length - sample.length) > maxEdits) return false;

  // Only cells within maxEdits of the diagonal can still meet the threshold.
  const tooFar = maxEdits + 1;
  let previous = new Uint16Array(sample.length + 1).fill(tooFar);
  let current = new Uint16Array(sample.length + 1);
  for (let j = 0; j <= Math.min(sample.length, maxEdits); j++) previous[j] = j;
  for (let i = 1; i <= text.length; i++) {
    const start = Math.max(1, i - maxEdits);
    const end = Math.min(sample.length, i + maxEdits);
    current[start - 1] = start === 1 ? i : tooFar;
    if (end < sample.length) current[end + 1] = tooFar;
    let best = current[start - 1]!;
    for (let j = start; j <= end; j++) {
      current[j] = Math.min(
        current[j - 1]! + 1,
        previous[j]! + 1,
        previous[j - 1]! + (text[i - 1] === sample[j - 1] ? 0 : 1),
      );
      best = Math.min(best, current[j]!);
    }
    if (best > maxEdits) return false;
    [previous, current] = [current, previous];
  }
  return previous[sample.length]! <= maxEdits;
}

function matchingBurstUsers(ctx: ModerationContext, cfg: BotProtectionConfig, nowMs: number): Set<string> {
  const users = new Set<string>();
  if (ctx.text.length > MAX_MESSAGE_LENGTH) return users;
  // Dasselbe GIF mehrerer Abonnenten ist kein Schwarm: Verglichen wird nur Getipptes.
  const text = (ctx.typedText ?? ctx.text).trim().toLowerCase();
  if (text.length < 3 || text.length > MAX_MESSAGE_LENGTH) return users;

  const scope = JSON.stringify([ctx.provider, ctx.channelId]);
  const windowMs = Math.max(1, cfg.windowSeconds) * 1000;
  const recent = (burstTracker.get(scope) ?? []).filter((sample) =>
    nowMs - sample.atMs <= windowMs && (sample.userId !== ctx.userId || sample.text !== text),
  );
  if (recent.length >= MAX_BURST_SAMPLES) recent.shift();
  recent.push({ userId: ctx.userId, atMs: nowMs, text });
  burstTracker.delete(scope);
  burstTracker.set(scope, recent);
  if (burstTracker.size > MAX_BURST_CHANNELS) burstTracker.delete(burstTracker.keys().next().value!);

  users.add(ctx.userId);
  const threshold = cfg.minTextSimilarityPercent ?? 100;
  const hasAgeLimit = (cfg.maxAccountAgeDays ?? 0) > 0;
  for (let i = recent.length - 2; i >= 0; i--) {
    const sample = recent[i]!;
    if (users.has(sample.userId) || !matchesBurstText(text, sample.text, threshold)) continue;
    users.add(sample.userId);
    if (!hasAgeLimit && users.size >= cfg.minUniqueUsers) break;
  }
  return users;
}

function normalizeBotProtection(raw: unknown): BotProtectionConfig {
  if (typeof raw !== "object" || raw === null) return { ...DEFAULT_BOT_PROTECTION };
  const cfg = raw as Record<string, unknown>;
  const action = ACTION_KINDS.find((a) => a === cfg.action) ?? DEFAULT_BOT_PROTECTION.action;
  const windowSeconds =
    typeof cfg.windowSeconds === "number" && Number.isFinite(cfg.windowSeconds)
      ? Math.min(120, Math.max(5, Math.trunc(cfg.windowSeconds)))
      : DEFAULT_BOT_PROTECTION.windowSeconds;
  const minUniqueUsers =
    typeof cfg.minUniqueUsers === "number" && Number.isFinite(cfg.minUniqueUsers)
      ? Math.min(20, Math.max(2, Math.trunc(cfg.minUniqueUsers)))
      : DEFAULT_BOT_PROTECTION.minUniqueUsers;
  const timeoutSeconds =
    typeof cfg.timeoutSeconds === "number" && Number.isFinite(cfg.timeoutSeconds)
      ? Math.min(86_400, Math.max(10, Math.trunc(cfg.timeoutSeconds)))
      : DEFAULT_BOT_PROTECTION.timeoutSeconds;
  const maxAccountAgeDays = isFiniteNumber(cfg.maxAccountAgeDays)
    ? Math.min(365, Math.trunc(cfg.maxAccountAgeDays))
    : 0;
  const minTextSimilarityPercent = isFiniteNumber(cfg.minTextSimilarityPercent)
    ? Math.min(100, Math.max(50, Math.trunc(cfg.minTextSimilarityPercent)))
    : 100;
  return {
    enabled: cfg.enabled === true,
    windowSeconds,
    minUniqueUsers,
    action,
    timeoutSeconds,
    ...(maxAccountAgeDays > 0 ? { maxAccountAgeDays } : {}),
    ...(minTextSimilarityPercent < 100 ? { minTextSimilarityPercent } : {}),
  };
}

/**
 * Verlaufseintrag (mod_log): Der Typ liegt in `@cactus/contracts`, weil
 * Migration 001 die Contracts als Schema-Quelle benennt (Befund 11.11.).
 * Hier nur weitergereicht, damit bestehende Importe stabil bleiben.
 */
export type { ModLogEntry };

const RULE_KINDS: readonly ModRuleKind[] = ["caps", "links", "blacklist", "whitelist", "repeat", "emotes", "symbols", "length"];
const ACTION_KINDS: readonly ModActionKind[] = ["delete", "timeout", "ban"];

interface ModLogRow {
  id: string;
  at_ms: number;
  display_name: string;
  action: string;
  success: number;
  error: string | null;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === "string");
}

/**
 * `params` FELDWEISE pro Regel-Art prüfen (Befund 11.11.): die core-Auswertung
 * castet `rule.params` und greift direkt auf `terms` / `allowList` /
 * `minTextLength` zu. Eine Regel mit `{}` als params wirft dort einen TypeError
 * mitten in der Chat-Pipeline; hier wird sie zum sichtbaren Lesefehler, den die
 * `loadRules`-Aufrufer bereits abfangen (§06).
 */
function validateParams(kind: ModRuleKind, raw: unknown, path: string): ModRuleParams {
  const params = raw as Record<string, unknown>;
  switch (kind) {
    case "caps": {
      const maxCapsPercent = params.maxCapsPercent;
      const maxConsecutiveCaps = params.maxConsecutiveCaps;
      const minTextLength = params.minTextLength;
      if (!isFiniteNumber(maxCapsPercent)) {
        throw new Error(`${path}.params.maxCapsPercent: expected a finite number`);
      }
      if (!isFiniteNumber(maxConsecutiveCaps)) {
        throw new Error(`${path}.params.maxConsecutiveCaps: expected a finite number`);
      }
      if (!isFiniteNumber(minTextLength)) {
        throw new Error(`${path}.params.minTextLength: expected a finite number`);
      }
      return { maxCapsPercent, maxConsecutiveCaps, minTextLength };
    }
    case "links": {
      const allowList = params.allowList;
      const blockList = params.blockList;
      const blockAllLinks = params.blockAllLinks;
      if (!isStringArray(allowList)) {
        throw new Error(`${path}.params.allowList: expected a string list`);
      }
      if (!isStringArray(blockList)) {
        throw new Error(`${path}.params.blockList: expected a string list`);
      }
      if (typeof blockAllLinks !== "boolean") {
        throw new Error(`${path}.params.blockAllLinks: expected a boolean`);
      }
      return { allowList: [...allowList], blockList: [...blockList], blockAllLinks };
    }
    case "blacklist":
    case "whitelist": {
      const terms = params.terms;
      if (!isStringArray(terms)) {
        throw new Error(`${path}.params.terms: expected a string list`);
      }
      return { terms: [...terms] };
    }
    case "repeat": {
      const { maxRepeats, windowSeconds } = params;
      if (!isFiniteNumber(maxRepeats) || !isFiniteNumber(windowSeconds)) {
        throw new Error(`${path}.params: maxRepeats and windowSeconds must be numbers`);
      }
      return { maxRepeats: clamp(maxRepeats, 2, 20), windowSeconds: clamp(windowSeconds, 5, 600) };
    }
    case "emotes": {
      if (!isFiniteNumber(params.maxEmotes)) throw new Error(`${path}.params.maxEmotes: expected a finite number`);
      return { maxEmotes: clamp(params.maxEmotes, 1, 100) };
    }
    case "symbols": {
      const { maxSymbolPercent, minTextLength } = params;
      if (!isFiniteNumber(maxSymbolPercent) || !isFiniteNumber(minTextLength)) {
        throw new Error(`${path}.params: maxSymbolPercent and minTextLength must be numbers`);
      }
      return { maxSymbolPercent: clamp(maxSymbolPercent, 10, 100), minTextLength: clamp(minTextLength, 0, 500) };
    }
    case "length": {
      if (!isFiniteNumber(params.maxLength)) throw new Error(`${path}.params.maxLength: expected a finite number`);
      return { maxLength: clamp(params.maxLength, 10, 500) };
    }
  }
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

/* ── Verlauf je Zuschauer, Verstoß-Zähler und Link-Freigaben (nur im Speicher) ── */

const MAX_TRACKED_USERS = 500;
const MAX_MESSAGES_PER_USER = 20;
/** Älter als das größte Wiederholungs-Fenster (600 s) braucht kein Verlauf mehr. */
const HISTORY_MAX_AGE_MS = 600_000;
const messageHistory = new Map<string, Array<{ text: string; atMs: number }>>();
const strikeTracker = new Map<string, { count: number; lastAtMs: number }>();
const linkPermits = new Map<string, number>();
const MAX_LINK_PERMITS = 200;

export function resetModerationRuntime(): void {
  messageHistory.clear();
  strikeTracker.clear();
  linkPermits.clear();
}

function historyKey(ctx: ModerationContext): string {
  return JSON.stringify([ctx.provider, ctx.channelId, ctx.userId]);
}

/** Frühere Nachrichten holen und die aktuelle danach vermerken. */
function takeHistory(ctx: ModerationContext, nowMs: number): Array<{ text: string; atMs: number }> {
  const key = historyKey(ctx);
  const earlier = (messageHistory.get(key) ?? []).filter((m) => nowMs - m.atMs <= HISTORY_MAX_AGE_MS);
  const next = [...earlier, { text: ctx.text.slice(0, 500), atMs: nowMs }].slice(-MAX_MESSAGES_PER_USER);
  messageHistory.delete(key); // neu einsortieren: zuletzt aktive Zuschauer bleiben am längsten
  setBounded(messageHistory, key, next, MAX_TRACKED_USERS);
  return earlier;
}

function permitKey(name: string): string {
  return name.trim().replace(/^@+/, "").toLowerCase();
}

function normalizeEscalation(raw: unknown): EscalationConfig {
  if (typeof raw !== "object" || raw === null) return { ...DEFAULT_ESCALATION, steps: [...DEFAULT_ESCALATION.steps] };
  const cfg = raw as Record<string, unknown>;
  const steps: EscalationStep[] = [];
  if (Array.isArray(cfg.steps)) {
    for (const entry of cfg.steps.slice(0, 6)) {
      if (typeof entry !== "object" || entry === null) continue;
      const step = entry as Record<string, unknown>;
      const action = ACTION_KINDS.find((a) => a === step.action);
      if (action === undefined) continue;
      steps.push({
        action,
        ...(action === "timeout"
          ? { timeoutSeconds: isFiniteNumber(step.timeoutSeconds) ? clamp(step.timeoutSeconds, 10, 1_209_600) : 600 }
          : {}),
      });
    }
  }
  return {
    enabled: cfg.enabled === true,
    resetMinutes: isFiniteNumber(cfg.resetMinutes) ? clamp(cfg.resetMinutes, 1, 1440) : DEFAULT_ESCALATION.resetMinutes,
    steps: steps.length > 0 ? steps : [...DEFAULT_ESCALATION.steps],
  };
}

/**
 * Regel-Validierung: defekte Regeln werden GEWORFEN (sichtbarer Lesefehler),
 * nie stillschweigend als leerer Bestand interpretiert (§06). Exportiert für
 * Tests — derselbe Pfad beim Lesen (`loadRules`) und Schreiben (`saveRules`).
 */
export function validateModRules(value: unknown): ModRule[] {
  if (!Array.isArray(value)) {
    throw new Error(`settings key "${RULES_KEY}" does not hold a rule list`);
  }
  return value.map((raw, i) => {
    if (typeof raw !== "object" || raw === null) {
      throw new Error(`${RULES_KEY}[${i}]: rule is not an object`);
    }
    const rule = raw as Record<string, unknown>;
    const kind = RULE_KINDS.find((k) => k === rule.kind);
    if (!kind) {
      throw new Error(`${RULES_KEY}[${i}]: unknown rule kind "${String(rule.kind)}"`);
    }
    const action = ACTION_KINDS.find((a) => a === rule.action);
    if (!action) {
      throw new Error(`${RULES_KEY}[${i}]: unknown action "${String(rule.action)}"`);
    }
    if (typeof rule.id !== "string" || rule.id === "") {
      throw new Error(`${RULES_KEY}[${i}]: missing rule id`);
    }
    if (typeof rule.params !== "object" || rule.params === null) {
      throw new Error(`${RULES_KEY}[${i}]: missing params`);
    }
    const timeoutSeconds = rule.timeoutSeconds;
    return {
      id: rule.id,
      kind,
      enabled: rule.enabled === true,
      params: validateParams(kind, rule.params, `${RULES_KEY}[${i}]`),
      action,
      ...(typeof timeoutSeconds === "number" && Number.isFinite(timeoutSeconds)
        ? { timeoutSeconds: Math.trunc(timeoutSeconds) }
        : {}),
    } satisfies ModRule;
  });
}

function toLogEntry(row: ModLogRow): ModLogEntry {
  const action = ACTION_KINDS.find((a) => a === row.action);
  if (!action) {
    throw new Error(`mod_log row "${row.id}": unknown action "${row.action}"`);
  }
  return {
    id: row.id,
    atMs: row.at_ms,
    displayName: row.display_name,
    action,
    success: row.success === 1,
    ...(row.error != null ? { error: row.error } : {}),
  };
}

export const moderationService = {
  async loadBotProtection(): Promise<BotProtectionConfig> {
    const all = await settingsRepo.getAll();
    return normalizeBotProtection(all[BOT_PROTECTION_KEY]);
  },

  async saveBotProtection(cfg: BotProtectionConfig): Promise<boolean> {
    try {
      const clean = normalizeBotProtection(cfg);
      await settingsRepo.setMany([[BOT_PROTECTION_KEY, clean as unknown as Record<string, unknown>]]);
      return true;
    } catch {
      return false;
    }
  },

  async evaluateBotBurst(ctx: ModerationContext, cfg: BotProtectionConfig, nowMs = Date.now()): Promise<ModViolation | null> {
    if (!cfg.enabled) return null;
    if (ctx.roles.some((r) => r === "broadcaster" || r === "moderator" || r === "vip")) return null;
    const maxAgeDays = cfg.maxAccountAgeDays ?? 0;
    if (maxAgeDays > 0 && ctx.provider !== "twitch") return null;
    const users = matchingBurstUsers(ctx, cfg, nowMs);
    if (users.size < cfg.minUniqueUsers) return null;

    if (maxAgeDays > 0) {
      const times = await getTwitchAccountCreationTimes([...users]);
      const earliest = nowMs - maxAgeDays * DAY_MS;
      const isYoung = (id: string): boolean => {
        const created = times.get(id);
        return created !== undefined && created >= earliest && created <= nowMs;
      };
      if (!isYoung(ctx.userId)) return null;
      let youngCount = 0;
      for (const id of users) {
        if (isYoung(id) && ++youngCount >= cfg.minUniqueUsers) break;
      }
      if (youngCount < cfg.minUniqueUsers) return null;
    }
    return {
      ruleId: "bot-protection",
      kind: "blacklist",
      action: cfg.action,
      ...(cfg.action === "timeout" ? { timeoutSeconds: cfg.timeoutSeconds } : {}),
      reason: "Bot-Burst erkannt",
    };
  },

  async loadRules(): Promise<ModRule[]> {
    const all = await settingsRepo.getAll();
    const raw = all[RULES_KEY];
    if (raw === undefined || raw === null) return [];
    return validateModRules(raw);
  },

  /** Persistiert Regeln und optional Bot-Schutz atomar. */
  async saveRules(rules: readonly ModRule[], botProtection?: BotProtectionConfig): Promise<boolean> {
    try {
      // Gleiche Validierung wie beim Lesen — Schreiben kaputter Regeln verhindern.
      validateModRules(rules);
      const entries: Array<[string, SettingsValue]> = [[RULES_KEY, [...rules]]];
      if (botProtection !== undefined) {
        const cfg = botProtection;
        if (
          !cfg ||
          typeof cfg.enabled !== "boolean" ||
          !ACTION_KINDS.includes(cfg.action) ||
          ![cfg.windowSeconds, cfg.minUniqueUsers, cfg.timeoutSeconds].every(isFiniteNumber) ||
          (cfg.maxAccountAgeDays !== undefined && !isFiniteNumber(cfg.maxAccountAgeDays)) ||
          (cfg.minTextSimilarityPercent !== undefined && !isFiniteNumber(cfg.minTextSimilarityPercent))
        ) return false;
        entries.push([BOT_PROTECTION_KEY, { ...normalizeBotProtection(cfg) }]);
      }
      await settingsRepo.setMany(entries);
      return true;
    } catch {
      return false;
    }
  },

  /**
   * Reiner Testlauf (KEINE Provider-Aktion): bewertet `message` für `role`
   * mit den übergebenen Regeln über die core-Logik. Synthetischer Kontext,
   * da der Test-Tab keine echte Nachricht hat.
   */
  testRules(message: string, role: ChatRole, rules: readonly ModRule[]): ModViolation[] {
    const ctx: ModerationContext = {
      messageId: "test",
      userId: "test-user",
      displayName: "test",
      roles: [role],
      channelId: "test",
      provider: "twitch",
      text: message,
    };
    return evaluateMessage(rules, ctx);
  },

  /**
   * Echte Auswertung für den Chat-Pfad (pipeline nutzt denselben core). Ergänzt den Kontext um den
   * Nachrichtenverlauf des Zuschauers (Wiederholungs-Filter) und eine ggf. erteilte Link-Freigabe.
   */
  evaluate(ctx: ModerationContext, rules: readonly ModRule[], nowMs: number = Date.now()): ModViolation[] {
    const earlier = takeHistory(ctx, nowMs);
    const permitUntil = linkPermits.get(permitKey(ctx.displayName));
    return evaluateMessage(rules, {
      ...ctx,
      nowMs,
      recentOwnMessages: earlier,
      linkPermitted: permitUntil !== undefined && permitUntil > nowMs,
    });
  },

  /** Text außerhalb des Chat-Verlaufs (Cheer, Reward-Eingabe, Resub): dieselben Regeln, ohne Wiederholungszähler. */
  evaluateText(ctx: ModerationContext, rules: readonly ModRule[], nowMs: number = Date.now()): ModViolation[] {
    const permitUntil = linkPermits.get(permitKey(ctx.displayName));
    return evaluateMessage(rules, {
      ...ctx,
      nowMs,
      linkPermitted: permitUntil !== undefined && permitUntil > nowMs,
    });
  },

  /** `!permit <name>`: erlaubt dem Zuschauer für kurze Zeit Links. Gibt das Ablaufende (ms) zurück. */
  permitLinks(name: string, seconds: number, nowMs: number = Date.now()): number {
    const until = nowMs + clamp(seconds, 5, 3600) * 1000;
    setBounded(linkPermits, permitKey(name), until, MAX_LINK_PERMITS);
    return until;
  },

  async loadLinkPermitSeconds(): Promise<number> {
    const all = await settingsRepo.getAll();
    const raw = all[PERMIT_SECONDS_KEY];
    return isFiniteNumber(raw) ? clamp(raw, 5, 3600) : DEFAULT_LINK_PERMIT_SECONDS;
  },

  async saveLinkPermitSeconds(seconds: number): Promise<boolean> {
    try {
      await settingsRepo.setMany([[PERMIT_SECONDS_KEY, clamp(seconds, 5, 3600)]]);
      return true;
    } catch {
      return false;
    }
  },

  async loadEscalation(): Promise<EscalationConfig> {
    const all = await settingsRepo.getAll();
    return normalizeEscalation(all[ESCALATION_KEY]);
  },

  async saveEscalation(config: EscalationConfig): Promise<boolean> {
    try {
      await settingsRepo.setMany([[ESCALATION_KEY, normalizeEscalation(config) as unknown as Record<string, unknown>]]);
      return true;
    } catch {
      return false;
    }
  },

  /**
   * Zählt einen Verstoß (innerhalb der Frist) und liefert die Maßnahme der Eskalationsleiter.
   * Ohne eingeschaltete Leiter bleibt `base` unverändert und es wird nichts gezählt.
   */
  applyEscalation(
    ctx: Pick<ModerationContext, "provider" | "channelId" | "userId">,
    base: ModAction,
    config: EscalationConfig,
    nowMs: number = Date.now(),
  ): ModAction {
    if (!config.enabled) return base;
    const key = JSON.stringify([ctx.provider, ctx.channelId, ctx.userId]);
    const previous = strikeTracker.get(key);
    const expired = previous === undefined || nowMs - previous.lastAtMs > config.resetMinutes * 60_000;
    const count = expired ? 1 : previous.count + 1;
    strikeTracker.delete(key);
    setBounded(strikeTracker, key, { count, lastAtMs: nowMs }, MAX_TRACKED_USERS);
    return escalate(base, count, config);
  },

  /** Verlauf: neueste zuerst (begrenzt, damit die UI responsiv bleibt). */
  async listLog(limit = 200): Promise<ModLogEntry[]> {
    const db = await getDb();
    const rows = await db.select<ModLogRow[]>(
      "SELECT * FROM mod_log ORDER BY at_ms DESC LIMIT ?",
      [limit],
    );
    return rows.map(toLogEntry);
  },

  /**
   * Provider-Aktion protokollieren — NACH dem Versuch, mit ehrlichem
   * Erfolg/Fehler (Chat-Pipeline). Wirft bei DB-Fehlern (Sekundärpfad:
   * Aufrufer entscheiden, ob sie das warnen wollen).
   */
  async recordAction(entry: {
    displayName: string;
    action: ModActionKind;
    success: boolean;
    error?: string;
    atMs?: number;
  }): Promise<ModLogEntry> {
    if (!ACTION_KINDS.includes(entry.action)) {
      throw new Error(`unknown mod action: ${entry.action}`);
    }
    const logEntry: ModLogEntry = {
      id: newId(),
      atMs: entry.atMs ?? Date.now(),
      displayName: entry.displayName,
      action: entry.action,
      success: entry.success,
      ...(entry.error != null && entry.error !== "" ? { error: entry.error } : {}),
    };
    const db = await getDb();
    await db.execute(
      "INSERT INTO mod_log (id, at_ms, display_name, action, success, error) VALUES (?, ?, ?, ?, ?, ?)",
      [
        logEntry.id,
        logEntry.atMs,
        logEntry.displayName,
        logEntry.action,
        logEntry.success ? 1 : 0,
        logEntry.error ?? null,
      ],
    );
    return logEntry;
  },
};
