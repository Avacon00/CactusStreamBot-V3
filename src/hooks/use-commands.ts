/**
 * Befehls-Laufzeit (§12, Hooks-Schicht). Die Moderation entscheidet vorher in
 * services/moderation/gate.ts: Hier kommen nur freigegebene Nachrichten an.
 * Vier Aufgaben:
 * 1. Zuschauer-Merker (Watchtime) für eingebaute Befehle.
 * 2. Interaktive Befehle: Alias-Auflösung (core.resolveAlias), Policy
 *    (core.canRunCommand), Template (core.renderTemplate), Versand via IRC.
 * 3. Eingebauter Umfrage-Befehl `!vote` (§16): dieselbe Policy, lokale
 *    pollsService-Umfrage — ohne Datenbankzeile gleichen Namens.
 * 4. Timer-Scheduler: 15s-Tick mit core.timerDue; Commit (count+1 UND
 *    timerLastRunAt) NUR nach tatsächlichem Versand-Commit (§12: Retries
 *    zählen nicht doppelt).
 *
 * Ehrlichkeit:
 * - Ablehnungen (Cooldown/Rolle) bleiben STILL — kein Chat-Spam, keine
 *   erfundenen Antworten.
 * - Unbekannte „!"-Eingaben werden ignoriert (nicht jedes ! ist unser Befehl).
 * - {uptime} wird inline formatiert (h:mm). {viewers}/{title}/{game} kommen aus
 *   dem echten Helix-streams-Call (60-s-Cache, siehe streamTemplateVars);
 *   ohne Wert bleiben sie literal stehen — renderTemplate schreibt niemals
 *   "undefined"/"null" in den Chat (§03: keine erfundenen Werte).
 *
 * Grenzen (dokumentiert): Cooldown-/Aktivitätszähler leben im Speicher
 * (App-Neustart setzt sie zurück). Nach einem Commit wird der
 * betroffene Befehl gezielt im Store fortgeschrieben (kein Voll-Reload); die DB
 * bleibt Source of Truth und gleicht beim nächsten Seiten-Mount ab.
 *
 * Selbstnachrichten (Dashboard-Chat-Eingabe, §16): Der Bot erhält über IRC
 * jede selbst gesendete Nachricht zurück (chat.ts filtert den eigenen Absender
 * nicht, normalize.ts ebenso wenig). Der Eingabefeld-Pfad führt deshalb NUR
 * `twitchChat.send` aus und führt nichts lokal aus — die Ausführung erfolgt
 * genau einmal, über diesen Echo. Kein Cactus-Built-in läuft dadurch doppelt;
 * siehe src/components/dashboard/chat-composer.tsx.
 */

import { BUILTIN_COMMAND_TRIGGERS } from "@cactus/contracts";
import type {
  BuiltinCommandKey,
  BuiltinCommandPolicy,
  CommandWithTimer,
  NormalizedChatMessage,
  Poll,
} from "@cactus/contracts";
import {
  canRunCommand,
  looksLikeCommand,
  normalizeCommandName,
  renderTemplate,
  resolveAlias,
  timerCommit,
  splitFollowDuration,
  timerDue,
  type TemplateVar,
  type TimerDecision,
} from "@cactus/core";
import { toast } from "@/components/ui/toast";
import { getBuiltinPolicies } from "@/services/commands/builtin-policies";
import { loyaltyService } from "@/services/community/loyalty";
import { recordRecapEventSafely } from "@/services/community/recap";
import { pollsService } from "@/services/community/polls";
import { commandsRepo, loyaltyRepo } from "@/services/database";
import { quotesRepo } from "@/services/database/repositories/quotes";
import { quoteCommandReply } from "@/services/commands/quotes";
import { soundsRepo } from "@/services/database/repositories/sounds";
import { moderationService } from "@/services/moderation";
import { saveLocalClipIfEnabled, saveReplayGuarded } from "@/services/obs/replay-buffer";
import { triggerShoutoutOverlay } from "@/services/overlays/pub/chat";
import { triggerClipReplayOverlay } from "@/services/overlays/pub/stream";
import { soundboardService } from "@/services/soundboard";
import { setBounded } from "@/lib/bounded-map";
import { createKeyedLock, isTwitchLogin, neutralizeCommandPrefix } from "@/services/chat/outgoing";
import { createDuelBook } from "@/services/community/duels";
import { TwitchUserNotFoundError, twitchApi } from "@/services/twitch/api";
import { twitchAuth } from "@/services/twitch/auth";
import { twitchChat } from "@/services/twitch/chat";
import { useCommandsStore } from "@/stores/useCommandsStore";
import { useConnectionStore } from "@/stores/useConnectionStore";
import { isStreamLive, streamUptimeMs } from "./stream-state";
import { publicFailureOf, type ChatActionCommand, type PublicFailure } from "./public-failure";
import { runtimeStrings, type RuntimeStrings } from "./runtime-strings";

const TIMER_TICK_MS = 15_000;
/** Cache-Fenster für {game}/{title}/{viewers} (ein Helix-Call, nicht pro Nachricht). */
const STREAM_INFO_TTL_MS = 60_000;

const watchtimeFirstSeenMs = new Map<string, number>();
/** Obergrenzen für Merker, die mit der Zuschauerzahl wachsen (Dauerstream, Namens-Spam). */
const MAX_WATCHTIME_ENTRIES = 20_000;
const MAX_COOLDOWN_USERS_PER_COMMAND = 5_000;

const duels = createDuelBook();
/** Anzeigename (klein) → Konto aller, die geschrieben haben: findet Duellziele auch bei Namen in anderer Schrift. */
const chatters = new Map<string, { userId: string; displayName: string }>();
const MAX_CHATTERS = 5_000;

export function resetPendingDuels(): void {
  duels.clear();
  chatters.clear();
  watchtimeFirstSeenMs.clear();
}

function noteChatter(msg: NormalizedChatMessage): void {
  if (msg.provider === "twitch") setBounded(chatters, msg.displayName.toLowerCase(), { userId: msg.userId, displayName: msg.displayName }, MAX_CHATTERS);
}

/**
 * Konto zu dem Namen hinter `!duell`; `null`, wenn es ihn nicht gibt. Wirft, wenn Twitch nicht antwortet. In die
 * Antwort kommt nur ein Name, den Twitch kennt oder der die Form eines Logins hat, nie beliebiger Zuschauertext.
 */
async function findDuelTarget(typed: string): Promise<{ userId: string; displayName: string } | null> {
  const seen = chatters.get(typed.toLowerCase());
  if (seen !== undefined) return seen;
  if (!isTwitchLogin(typed)) return null;
  try {
    return { userId: await twitchApi.getUserId(typed.toLowerCase()), displayName: typed };
  } catch (err) {
    if (err instanceof TwitchUserNotFoundError) return null;
    throw err;
  }
}

export function noteWatchtimeSeen(userId: string): void {
  if (!watchtimeFirstSeenMs.has(userId)) {
    setBounded(watchtimeFirstSeenMs, userId, Date.now(), MAX_WATCHTIME_ENTRIES);
  }
}

/** commandId → userId → Epoch-ms des letzten erfolgreichen Laufs. */
const rouletteLock = createKeyedLock();
/** Befehle, deren Antwort gerade entsteht: `commandId\nuserId`. */
const runningCommands = new Set<string>();
const lastRunByUser = new Map<string, Map<string, number>>();
/** commandId → Chat-Nachrichten seit letztem Timer-Lauf. */
const chatCounts = new Map<string, number>();
let timerInterval: ReturnType<typeof setInterval> | null = null;
const firingTimers = new Set<string>();
const firstRunAnchors = new Map<string, number>();

export function formatUptime(ms: number): string {
  const totalMinutes = Math.floor(ms / 60_000);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return hours > 0 ? `${hours}h ${minutes}m` : `${minutes}m`;
}

function warn(scope: string, err: unknown): void {
  console.warn(scope, err instanceof Error ? err.message : String(err));
}

/**
 * Gescheiterter Aktionsbefehl (Audit N1): Liefert die Kennung für den Chat; den genauen Grund sieht nur die
 * Streamerin. Ein belegtes oder gesperrtes Replay-Fenster ist Alltag und erzeugt keinen Hinweis.
 */
function reportFailure(command: ChatActionCommand, err: unknown): PublicFailure {
  const reason = publicFailureOf(command, err);
  if (reason !== "replay-busy" && reason !== "replay-cooldown") {
    warn(`[commands] !${command} failed:`, err);
    toast.error(runtimeStrings().chatCommandFailed(command, err instanceof Error ? err.message : String(err)));
  }
  return reason;
}

/* ── 2) Stream-Vorlagenwerte {game}/{title}/{viewers} ───────────────── */

/**
 * V3 hält Stream-Metadaten NICHT global: use-twitch schreibt über stream-state
 * nur live/uptime. Die drei Vorlagenwerte kommen deshalb aus demselben echten
 * Helix-Endpunkt, der auch den Live-Zustand backfillt (twitchApi.getStreamInfo,
 * §11 — dieselbe Antwort liefert title/game_name/viewer_count), hier TTL-gecacht,
 * damit nicht jeder Befehl einen Netzwerk-Call auslöst.
 *
 * Ehrliche Regeln:
 * - Gefragt wird nur, wenn die Vorlage einen der drei Platzhalter enthält und
 *   die Twitch-API verbunden ist (ungefragte Calls würden nur Fehler produzieren).
 * - Fehlgeschlagene Läufe werden für dieselbe TTL gemerkt (kein Read-Sturm pro
 *   Nachricht) und liefern keine Werte — die Platzhalter bleiben literal stehen.
 * - Kein alter Wert wird als frisch ausgegeben: nach TTL-Ablauf gibt es so lange
 *   keine Werte, bis ein Call wieder erfolgreich war.
 * - Offline (kein Stream) heißt: keine Kategorie, kein Titel, keine Viewerzahl.
 *   Ein leeres Feld aus einer Live-Antwort gilt ebenfalls als „kein Wert".
 */
const STREAM_PLACEHOLDER = /\{(?:game|title|viewers)\}/;
const POINTS_PLACEHOLDER = /\{points\}/;
const TOP_PLACEHOLDER = /\{top\}/;
const COINFLIP_PLACEHOLDER = /\{coinflip\}/;
const FOLLOWAGE_PLACEHOLDER = /\{followage\}/;
const EXTRA_PLACEHOLDER_SPLIT = /(\{(?:top|coinflip)\})/;

function rollCoinflip(strings: RuntimeStrings): string {
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  const val = buf[0] ?? 0;
  return val % 2 === 0 ? strings.builtinCoinflipHeads() : strings.builtinCoinflipTails();
}

function renderCommandResponse(
  template: string,
  templateVars: Partial<Record<TemplateVar, string | number | null>>,
  extraVars: { top?: string; coinflip?: string },
): string {
  if (!TOP_PLACEHOLDER.test(template) && !COINFLIP_PLACEHOLDER.test(template)) {
    return renderTemplate(template, templateVars);
  }
  const parts = template.split(EXTRA_PLACEHOLDER_SPLIT);
  const combined = parts
    .map((part) => {
      if (part === "{top}") return extraVars.top ?? part;
      if (part === "{coinflip}") return extraVars.coinflip ?? part;
      return renderTemplate(part, templateVars, { maxOutputChars: Number.POSITIVE_INFINITY });
    })
    .join("");
  return renderTemplate(combined, {});
}

export type FollowageLookup = { kind: "ok"; text: string } | { kind: "none" } | { kind: "error" };

/** `{followage}`: seit wann der Zuschauer folgt (Helix, ein Aufruf pro Antwort). */
export async function lookupFollowage(userId: string, strings: RuntimeStrings): Promise<FollowageLookup> {
  if (useConnectionStore.getState().twitch.api.state !== "connected") return { kind: "error" };
  try {
    const since = await twitchApi.getFollowedSince(userId);
    if (since === null) return { kind: "none" };
    const parts = splitFollowDuration(since, Date.now());
    if (parts === null) return { kind: "error" };
    return { kind: "ok", text: strings.followageText(parts.years, parts.months, parts.days) };
  } catch (err) {
    warn("[commands] follow date lookup failed:", err);
    return { kind: "error" };
  }
}

/** Erstes Argument ohne „@“ als Zielname (`{touser}`); ohne Argument der Absender. */
export function targetUserName(argsText: string, fallback: string): string {
  const first = argsText.trim().split(/\s+/)[0]?.replace(/^@+/, "") ?? "";
  return first !== "" ? first : fallback;
}

export interface StreamTemplateVars {
  game?: string;
  title?: string;
  viewers?: number;
}

let streamInfoFetchedAtMs = 0;
let streamInfoVars: StreamTemplateVars = {};
/**
 * Laufender Abruf — Nachrichten, die währenddessen eintreffen, teilen GENAU
 * diesen einen Call (statt leer zurückzufallen und den Platzhalter zu senden).
 */
let streamInfoInFlight: Promise<StreamTemplateVars> | null = null;

async function fetchStreamTemplateVars(): Promise<StreamTemplateVars> {
  const startedAtMs = Date.now();
  try {
    const info = await twitchApi.getStreamInfo();
    // Nur ein Live-Stream hat Kategorie, Titel und eine Viewerzahl. Ein
    // einzelnes leeres Feld einer Live-Antwort gilt ebenfalls als „kein Wert".
    streamInfoVars = info.live
      ? {
          ...(info.gameName !== "" ? { game: info.gameName } : {}),
          ...(info.title !== "" ? { title: info.title } : {}),
          ...(info.viewerCount !== null ? { viewers: info.viewerCount } : {}),
        }
      : {};
  } catch (err) {
    // Fehler merkt sich der Zeitstempel: derselbe Call läuft nicht pro
    // Nachricht erneut (Muster wie rulesErrorCache). Werte bleiben leer —
    // kein alter Stand wird als frisch ausgegeben.
    warn("[commands] stream info unreadable — {game}/{title}/{viewers} stay literal:", err);
    streamInfoVars = {};
  }
  streamInfoFetchedAtMs = startedAtMs;
  return streamInfoVars;
}

export function streamTemplateVars(template: string): Promise<StreamTemplateVars> {
  if (!STREAM_PLACEHOLDER.test(template)) return Promise.resolve({});
  // Ohne verbundene API gibt es nichts Aktuelles — lieber Platzhalter als ein
  // Wert, dessen Alter wir nicht mehr bestätigen können.
  if (useConnectionStore.getState().twitch.api.state !== "connected") return Promise.resolve({});
  if (Date.now() - streamInfoFetchedAtMs < STREAM_INFO_TTL_MS) return Promise.resolve(streamInfoVars);
  streamInfoInFlight ??= fetchStreamTemplateVars().finally(() => {
    streamInfoInFlight = null;
  });
  return streamInfoInFlight;
}

/* ── 3) Interaktive Befehle ─────────────────────────────────────────── */

/**
 * Gezielte lokale Fortschreibung EINES Befehls im Store (Befund 11.11.):
 * vorher lief nach jedem Chat-Commit und jedem Timer-Commit `store.load()`,
 * also ZWEI Reads über die ganze Tabelle (commandsRepo.list + listAliases) —
 * in chat-lastigen Kanälen ein Read-Sturm, dessen Ergebnis außerdem per
 * Last-Writer-Wins über `items` lief (ein langsames load() konnte einen
 * inzwischen gespeicherten Editor-Stand überschreiben).
 *
 * Der Commit selbst ist zu diesem Zeitpunkt bereits persistiert; die UI braucht
 * nur den geänderten Eintrag. `setState` mit Funktion arbeitet auf dem frischen
 * Zustand, nicht auf dem Snapshot von vor den awaits; relative Commits
 * (`count = count + 1` in der DB) werden deshalb ebenfalls relativ auf den
 * frischen Eintrag angewandt und überschreiben keine gleichzeitige Editor-
 * Änderung mit einem veralteten Stand. Die DB bleibt Source of Truth: der
 * nächste Seiten-Mount (CommandsPage → load()) gleicht ab.
 */
function patchCommandLocally(
  commandId: string,
  patch: Partial<CommandWithTimer> | ((item: CommandWithTimer) => Partial<CommandWithTimer>),
): void {
  useCommandsStore.setState((state) => ({
    items: state.items.map((item) =>
      item.id === commandId ? { ...item, ...(typeof patch === "function" ? patch(item) : patch) } : item,
    ),
  }));
}

/**
 * Cooldown-Fortschreibung EINES Laufs pro Nutzer (Chat-Befehle und der
 * eingebaute !vote nutzen dieselbe Tabelle `commandId → userId → Epoch-ms`).
 */
function rememberRun(commandId: string, userId: string, atMs: number): void {
  let userMap = lastRunByUser.get(commandId);
  if (userMap === undefined) {
    userMap = new Map<string, number>();
    lastRunByUser.set(commandId, userMap);
  }
  setBounded(userMap, userId, atMs, MAX_COOLDOWN_USERS_PER_COMMAND);
}

/** Momentaufnahme der Nutzer-Cooldowns eines Befehls für core.canRunCommand. */
function lastRunSnapshot(commandId: string): Record<string, number> {
  const snapshot: Record<string, number> = {};
  const perUser = lastRunByUser.get(commandId);
  if (perUser !== undefined) {
    for (const [userId, atMs] of perUser) snapshot[userId] = atMs;
  }
  return snapshot;
}

export async function runCommandForMessage(msg: NormalizedChatMessage): Promise<void> {
  noteChatter(msg);
  if (!looksLikeCommand(msg.text)) return;
  const store = useCommandsStore.getState();

  const trimmed = msg.text.trim();
  const spaceIdx = trimmed.search(/\s/);
  const invoked = spaceIdx === -1 ? trimmed : trimmed.slice(0, spaceIdx);
  const argsText = spaceIdx === -1 ? "" : trimmed.slice(spaceIdx + 1).trim();

  const resolution = resolveAlias(invoked, store.items, store.aliases);
  if (resolution === null) {
    // Kein Datenbank-Befehl und kein Alias: eingebaute Aktionsbefehle (§16).
    // resolveAlias ist die einzige Stelle, die den Namen beansprucht — eine
    // eigene Zeile in der Datenbank (oder ein Alias darauf) verdrängt den
    // eingebauten Handler vollständig, damit dieselbe Eingabe nie zwei
    // Antworten erzeugt.
    const builtinName = normalizeCommandName(invoked);
    // Einstellbare Regeln (an/aus, Mindestrolle, Cooldown) gelten für alle zwölf eingebauten Aktionsbefehle,
    // Aliase eingeschlossen. Eine Ablehnung bleibt still, wie bei eigenen Befehlen.
    const policyKey = BUILTIN_COMMAND_TRIGGERS[builtinName];
    if (policyKey !== undefined && !(await builtinAllowed(policyKey, msg))) return;
    if (builtinName === VOTE_COMMAND_NAME) {
      await runVoteCommand(msg, argsText);
      return;
    }
    await runBuiltinActionCommand(builtinName, msg, argsText);
    return;
  }
  // resolveAlias liefert den Command-Typ; die Timer-Felder kommen aus dem Store.
  const command = store.items.find((c) => c.id === resolution.command.id);
  if (command === undefined) return;

  // Erst prüfen, dann nachschlagen (Audit M5): Ein abgelehnter Aufruf kostet weder Helix noch Datenbank.
  const decision = canRunCommand({
    // HIER zählt nur disabled/Rolle/Cooldown. Die Timer-Gatter
    // (timerOnlyWhenLive/timerMinChatMessages) gehören ausschließlich in den
    // Timer-Pfad — core.timerDue prüft sie dort (und tickTimers überspringt
    // offline zusätzlich). core.canRunCommand knüpft beide Gatter an
    // command.timerEnabled; für die Chat-Auslösung wird der Schalter deshalb
    // abgeschaltet (Befund 13.11.: ein Befehl mit Live-only-Timer war per Chat
    // blockiert, obwohl derselbe Pfad sonst aus einer Chat-Nachricht antwortet).
    command: { ...command, timerEnabled: false },
    senderRoles: msg.roles,
    lastRunByUserMs: lastRunSnapshot(command.id),
    senderUserId: msg.userId,
    nowMs: Date.now(),
    cooldownSeconds: command.cooldownSeconds ?? 0,
    isLive: isStreamLive(),
  });
  if (!decision.allowed) return; // still abgelehnt (kein Spam)

  // Ein Lauf je Zuschauer und Befehl: Bis zum Versand ist die Abklingzeit noch nicht vermerkt, sonst
  // antworteten zwei schnelle Nachrichten doppelt. Jeder Ausgang gibt die Reservierung wieder frei.
  const reservation = `${command.id}\n${msg.userId}`;
  if (runningCommands.has(reservation)) return;
  runningCommands.add(reservation);
  try {
    await answerCommand(command, msg, invoked, argsText);
  } finally {
    runningCommands.delete(reservation);
  }
}

/** Werte nachschlagen, Antwort senden und den Lauf vermerken; Berechtigung ist bereits geprüft. */
async function answerCommand(
  command: CommandWithTimer,
  msg: NormalizedChatMessage,
  invoked: string,
  argsText: string,
): Promise<void> {
  const strings = runtimeStrings();
  const [streamVars, pointsResult, topResult, followageResult] = await Promise.all([
    streamTemplateVars(command.response),
    POINTS_PLACEHOLDER.test(command.response)
      ? loyaltyRepo
          .getAccount(msg.userId)
          .then((account) => ({ ok: true as const, value: account !== null ? account.points : 0 }))
          .catch((err) => {
            warn("[commands] points lookup failed — {points} stays literal:", err);
            return { ok: false as const };
          })
      : Promise.resolve(null),
    TOP_PLACEHOLDER.test(command.response)
      ? loyaltyRepo
          .listTop(5)
          .then((accounts) => ({ ok: true as const, accounts }))
          .catch((err) => {
            warn("[commands] top leaderboard lookup failed:", err);
            return { ok: false as const };
          })
      : Promise.resolve(null),
    FOLLOWAGE_PLACEHOLDER.test(command.response) ? lookupFollowage(msg.userId, strings) : Promise.resolve(null),
  ]);

  if (topResult !== null && !topResult.ok) {
    return;
  }

  let topEmpty = false;
  let topVar: string | undefined;
  if (topResult !== null && topResult.ok) {
    const ranked = topResult.accounts;
    if (ranked.length === 0) {
      topEmpty = true;
      topVar = strings.builtinTopEmpty();
    } else {
      topVar = ranked
        .map((account, index) => `${index + 1}. ${account.displayName} (${account.points})`)
        .join(", ");
    }
  }

  const coinflipVar = COINFLIP_PLACEHOLDER.test(command.response)
    ? rollCoinflip(strings)
    : undefined;

  const nowMs = Date.now();
  const canonicalName = normalizeCommandName(command.name);
  let rendered: string;
  if (command.origin === "builtin" && canonicalName === "top" && topEmpty) {
    rendered = strings.builtinTopEmpty();
  } else if (
    command.origin === "builtin" &&
    canonicalName === "game" &&
    command.response.includes("{game}") &&
    !streamVars.game
  ) {
    rendered = strings.builtinGameUnavailable();
  } else if (command.origin === "builtin" && canonicalName === "uptime" && streamUptimeMs() === null) {
    rendered = strings.builtinUptimeOffline();
  } else if (followageResult !== null && followageResult.kind !== "ok") {
    // Ohne Follow-Datum ergibt die eigene Antwort keinen Sinn: lieber ehrlich sagen, warum.
    rendered = renderTemplate(
      followageResult.kind === "none" ? strings.builtinFollowageNone() : strings.builtinFollowageUnavailable(),
      { user: msg.displayName },
    );
  } else {
    const uptimeMs = streamUptimeMs();
    rendered = renderCommandResponse(
      command.response,
      {
        user: msg.displayName,
        channel: msg.channelName ?? "",
        count: command.count + 1,
        text: argsText,
        touser: targetUserName(argsText, msg.displayName),
        random: 1 + Math.floor(Math.random() * 100),
        ...(followageResult !== null && followageResult.kind === "ok" ? { followage: followageResult.text } : {}),
        command: normalizeCommandName(invoked),
        ...(uptimeMs !== null ? { uptime: formatUptime(uptimeMs) } : {}),
        ...(pointsResult !== null && pointsResult.ok ? { points: pointsResult.value } : {}),
        ...streamVars,
      },
      {
        ...(topVar !== undefined ? { top: topVar } : {}),
        ...(coinflipVar !== undefined ? { coinflip: coinflipVar } : {}),
      },
    );
  }

  try {
    twitchChat.send(neutralizeCommandPrefix(rendered)); // synchron: wirft ohne Socket; Rate-Limit-NOTICEs kommen als Systemmeldung zurück (chat.ts)
  } catch (err) {
    // KEIN Commit bei Versandfehler (§12) — kein count, kein Cooldown.
    warn("[commands] send failed — not committed:", err);
    return;
  }

  rememberRun(command.id, msg.userId, nowMs);

  let countCommitted = false;
  try {
    await commandsRepo.incrementCount(command.id);
    countCommitted = true;
  } catch (err) {
    warn("[commands] count commit failed:", err);
  }
  await recordRecapEventSafely({
    kind: "command-run",
    commandId: command.id,
    commandName: command.name,
    atMs: nowMs,
  });
  // Nur bei bestätigtem Commit fortschreiben — sonst stünde ein Zähler in der
  // UI, den die DB nicht hat (§06). Relativ wie die DB (`count = count + 1`),
  // damit gleichzeitige Läufe desselben Befehls nicht einen Stand übergehen.
  if (countCommitted) patchCommandLocally(command.id, (item) => ({ count: item.count + 1 }));
}

/* ── 3b) Eingebauter Umfrage-Befehl !vote (§16) ─────────────────────── */

/**
 * V2 führte `!vote <option>` als eingebauten Befehl mit gesondertem
 * Dispatcher-Zweig (rebuild/06-CHAT-COMMANDS.md:22 und :37). V3 baute den
 * Stimmen-Pfad (pollsService.vote), aber nie die Chat-Auslösung — der Dienst
 * war von außen unerreichbar (Klasse E).
 *
 * Grenzen (bewusst, dokumentiert):
 * - Der Name gehört dem Nutzer: existiert eine Befehlszeile oder ein Alias
 *   „vote", läuft ausschließlich dieser Pfad (siehe runCommandForMessage) —
 *   nie beides, sonst erzeugt eine Eingabe zwei Antworten.
 * - Rolle, Aktiv-Schalter und Cooldown kommen aus den einstellbaren Regeln der eingebauten
 *   Befehle (BUILTIN_COMMAND_DEFAULTS: jede Rolle, 5 s pro Nutzer, solange nichts geändert wird);
 *   die Prüfung läuft zentral in `builtinAllowed`, bevor dieser Pfad erreicht wird.
 * - Nummerierung im Chat ist 1-basiert (`!vote 1` = erste Option); intern ist
 *   PollOption.index 0-basiert (communityRepo.createPoll).
 * - Bei mehreren laufenden Umfragen zählt die neueste (listPolls ist nach
 *   created_at_ms DESC sortiert) — V2 kannte genau eine „laufende
 *   unterstützte Umfrage" (FUNKTIONSKATALOG_DE.md:77).
 * - Kein Recap-Ereignis: SessionRecapEvent hat keinen poll-voted-Typ und die
 *   Stimmen stehen bereits in poll_votes (§06: nichts erfinden).
 */
const VOTE_COMMAND_NAME = "vote";
/** Nur positive Ganzzahlen — „0x2"/„2.0" sind keine Optionsnummern im Chat. */
const VOTE_OPTION_INPUT = /^\d+$/;

/** Synthetischer Policy-Träger: canRunCommand prüft Rolle, Aktiv-Schalter und Cooldown daran. */
function builtinPolicyCarrier(key: BuiltinCommandKey, policy: BuiltinCommandPolicy): CommandWithTimer {
  return {
    id: `builtin:${key}`,
    name: key,
    response: "",
    count: 0,
    enabled: policy.enabled,
    userLevel: policy.userLevel,
    cooldownSeconds: policy.cooldownSeconds,
    origin: "builtin",
    createdAtMs: 0,
    updatedAtMs: 0,
    timerEnabled: false,
    timerIntervalMinutes: 0,
    timerInitialDelayMinutes: 0,
    timerMinChatMessages: 0,
    timerOnlyWhenLive: false,
    timerRandomDelayMinutes: 0,
    timerLastRunAt: null,
  };
}

/**
 * Darf dieser Absender den eingebauten Befehl jetzt ausführen? Prüft die einstellbaren Regeln und
 * schreibt bei Erfolg den Cooldown fort. Zwischen Prüfung und Fortschreibung liegt kein await: zwei
 * schnelle Nachrichten desselben Nutzers sehen sonst beide „noch nicht gelaufen“. Der Cooldown zählt ab
 * dem Aufruf, auch bei einer Fehlerantwort, sonst spammt ein Nutzer mit falschen Eingaben unbegrenzt weiter.
 */
async function builtinAllowed(key: BuiltinCommandKey, msg: NormalizedChatMessage): Promise<boolean> {
  const policy = (await getBuiltinPolicies())[key];
  const carrier = builtinPolicyCarrier(key, policy);
  const nowMs = Date.now();
  const decision = canRunCommand({
    command: carrier,
    senderRoles: msg.roles,
    lastRunByUserMs: lastRunSnapshot(carrier.id),
    senderUserId: msg.userId,
    nowMs,
    cooldownSeconds: policy.cooldownSeconds,
    isLive: isStreamLive(),
  });
  if (!decision.allowed) return false;
  rememberRun(carrier.id, msg.userId, nowMs);
  return true;
}

/**
 * Chat-Antwort des Bots; ohne Socket oder bei erschöpftem Sendebudget entfällt sie (Zustand ist unabhängig).
 * `repeatKey` kennzeichnet Absagen und Nutzungshinweise: Dieselbe Art geht nur selten raus (Audit M13).
 */
function reply(text: string, repeatKey?: string): void {
  try {
    const safe = neutralizeCommandPrefix(text);
    if (repeatKey === undefined) twitchChat.send(safe);
    else twitchChat.send(safe, { repeatKey });
  } catch (err) {
    warn("[commands] reply not sent:", err);
  }
}

/** Nur lokale Umfragen zählen Chat-Stimmen; eine offizielle Twitch-Umfrage zählt Twitch selbst. */
function runningPoll(polls: readonly Poll[]): Poll | null {
  return polls.find((poll) => poll.status === "running" && poll.twitchId === undefined) ?? null;
}

async function runVoteCommand(
  msg: NormalizedChatMessage,
  argsText: string,
): Promise<void> {
  const strings = runtimeStrings();
  let poll: Poll | null;
  let polls: readonly Poll[];
  try {
    polls = await pollsService.list();
    poll = runningPoll(polls);
  } catch (err) {
    warn("[commands] !vote poll read failed:", err);
    reply(strings.voteFailed(), "vote-failed");
    return;
  }
  if (poll === null) {
    // Läuft nur eine offizielle Umfrage, stimmt der Chat dort über Twitch ab: keine Fehlantwort „keine Umfrage“.
    if (polls.some((p) => p.status === "running")) return;
    reply(strings.voteNoPoll(), "vote-no-poll");
    return;
  }

  const optionCount = poll.options.length;
  const raw = argsText.trim();
  if (raw === "") {
    reply(strings.voteUsage(optionCount), "vote-usage");
    return;
  }
  // Die Nummer im Chat ist 1-basiert, PollOption.index ist 0-basiert. Eine Zahl
  // außerhalb der Optionen (oder gar keine) findet schlicht keine Option —
  // dieselbe ehrliche Antwort, ohne zweite Bereichsrechnung, die man bei einer
  // Änderung übersehen könnte. NaN vergleicht mit keiner Option.
  const wanted = VOTE_OPTION_INPUT.test(raw) ? Number.parseInt(raw, 10) - 1 : Number.NaN;
  const option = poll.options.find((o) => o.index === wanted);
  if (option === undefined) {
    reply(strings.voteBadOption(optionCount), "vote-bad-option");
    return;
  }

  try {
    // vote() prüft den Status NOCH EINMAL in einem Statement (communityRepo) —
    // eine Antwort auf „vorhin gelaufen, jetzt geschlossen" kommt als Fehler
    // und wird hier ehrlich als Fehler beantwortet (§06).
    const updated = await pollsService.vote(poll.id, msg.userId, option.index);
    const label = updated.options.find((o) => o.index === option.index)?.label ?? option.label;
    reply(strings.voteAccepted(label));
  } catch (err) {
    warn("[commands] !vote write failed:", err);
    reply(strings.voteFailed(), "vote-failed");
  }
}

async function playLoyaltyRewardSound(soundId: string, title: string, strings: RuntimeStrings): Promise<void> {
  try {
    const sound = await soundsRepo.get(soundId);
    if (!sound?.enabled || !await soundboardService.pathExists(sound.path)) {
      toast.error(strings.builtinRedeemSoundUnavailable(title));
      return;
    }
    await soundboardService.play(sound);
  } catch (err) {
    warn("[commands] !redeem sound playback failed:", err);
    toast.error(strings.builtinRedeemSoundFailed(title));
  }
}

async function runBuiltinActionCommand(
  name: string,
  msg: NormalizedChatMessage,
  argsText: string,
): Promise<boolean> {
  const strings = runtimeStrings();
  const fmt = (template: string) => template.replaceAll("{user}", msg.displayName);
  /** Absagen zum eigenen Kontostand zählen je Zuschauer. */
  const insufficient = `insufficient:${msg.userId}`;
  noteWatchtimeSeen(msg.userId);

  switch (name) {
    case "watchtime":
    case "wt": {
      const account = await loyaltyRepo.getAccount(msg.userId);
      const firstSeen = watchtimeFirstSeenMs.get(msg.userId) ?? Date.now();
      const hours = Math.max(0, (Date.now() - firstSeen) / 3_600_000).toFixed(1);
      reply(fmt(strings.builtinWatchtimeResponse(hours, account?.points ?? 0)));
      return true;
    }

    case "permit": {
      const target = argsText.trim().split(/\s+/)[0]?.replace(/^@+/, "") ?? "";
      if (!isTwitchLogin(target)) {
        reply(fmt(strings.permitUsage()));
        return true;
      }
      const seconds = await moderationService.loadLinkPermitSeconds().catch(() => 60);
      moderationService.permitLinks(target, seconds);
      reply(strings.permitGranted(target, seconds));
      return true;
    }

    case "quote":
    case "zitat": {
      try {
        const text = await quoteCommandReply(
          {
            argsText,
            isModerator: msg.roles.includes("moderator") || msg.roles.includes("broadcaster"),
            addedBy: msg.displayName,
            game: streamInfoVars.game ?? "",
          },
          quotesRepo,
          strings,
        );
        reply(text);
      } catch (err) {
        warn("[commands] !quote failed:", err);
      }
      return true;
    }

    case "roulette": {
      // Pro Zuschauer nacheinander: parallele „!roulette all“ lesen sonst dasselbe Guthaben.
      await rouletteLock(msg.userId, async () => {
        const rawWager = argsText.split(/\s+/)[0]?.toLowerCase() ?? "";
        const account = await loyaltyRepo.getAccount(msg.userId);
        const balance = account?.points ?? 0;
        const wager =
          rawWager === "all"
            ? balance
            : /^\d+$/.test(rawWager)
              ? Number.parseInt(rawWager, 10)
              : 0;
        if (wager <= 0) {
          if (rawWager === "all") reply(fmt(strings.builtinRouletteInsufficient(balance)), insufficient);
          else reply(fmt(strings.builtinRouletteUsage()), "roulette-usage");
          return;
        }
        if (wager > balance) {
          reply(fmt(strings.builtinRouletteInsufficient(balance)), insufficient);
          return;
        }
        const win = Math.random() < 0.5;
        let updated: Awaited<ReturnType<typeof loyaltyRepo.adjust>>;
        try {
          // Auch der Gewinn verlangt den Einsatz beim Buchen: Parallel kann er gerade ausgegeben worden sein.
          updated = await loyaltyRepo.adjust(msg.userId, win ? wager : -wager, "roulette", msg.displayName, { atLeast: wager });
        } catch (err) {
          if (!(err instanceof Error && err.message.includes("insufficient points"))) throw err;
          const fresh = await loyaltyRepo.getAccount(msg.userId);
          reply(fmt(strings.builtinRouletteInsufficient(fresh?.points ?? 0)), insufficient);
          return;
        }
        reply(
          fmt(
            win
              ? strings.builtinRouletteWin(wager, updated.points)
              : strings.builtinRouletteLose(wager, updated.points),
          ),
        );
        return;
      });
      return true;
    }

    case "duell":
    case "duel": {
      const parts = argsText.trim().split(/\s+/).filter(Boolean);
      const typed = parts[0]?.replace(/^@+/, "").trim() ?? "";
      const wager = parts[1] && /^\d+$/.test(parts[1]) ? Number.parseInt(parts[1], 10) : 0;
      const usage = (): void => reply(fmt(strings.builtinDuelUsage()), "duel-usage");
      const alreadyOpen = (): void => reply(fmt(strings.builtinDuelAlreadyOpen()), `duel-open:${msg.userId}`);
      if (!typed || wager <= 0 || typed.toLowerCase() === msg.displayName.toLowerCase()) {
        usage();
        return true;
      }
      // Wer schon eine offene Einladung hat, kostet weder Datenbank noch Twitch.
      if (duels.hasChallenger(msg.userId)) {
        alreadyOpen();
        return true;
      }
      const balance = (await loyaltyRepo.getAccount(msg.userId))?.points ?? 0;
      if (balance < wager) {
        reply(fmt(strings.builtinRouletteInsufficient(balance)), insufficient);
        return true;
      }
      let target: { userId: string; displayName: string } | null;
      try {
        target = await findDuelTarget(typed);
      } catch (err) {
        warn("[commands] duel target lookup failed:", err);
        reply(fmt(strings.builtinDuelFailed()), "duel-failed");
        return true;
      }
      if (target === null) {
        reply(fmt(strings.builtinDuelUnknownTarget()), "duel-unknown");
        return true;
      }
      if (target.userId === msg.userId) {
        usage();
        return true;
      }
      const opened = duels.open({
        challengerId: msg.userId,
        challengerName: msg.displayName,
        targetId: target.userId,
        targetName: target.displayName,
        wager,
      });
      if (opened.ok) reply(fmt(strings.builtinDuelCreated(msg.displayName, target.displayName, wager)));
      else if (opened.reason === "challenger-busy") alreadyOpen();
      else if (opened.reason === "target-busy") reply(fmt(strings.builtinDuelTargetBusy(target.displayName)), `duel-busy:${target.userId}`);
      else reply(fmt(strings.builtinDuelTooMany()), "duel-full");
      return true;
    }

    case "accept": {
      const duel = duels.take(msg.userId);
      if (duel === null) {
        reply(fmt(strings.builtinDuelNoPending()), "duel-none");
        return true;
      }
      const challenger = { userId: duel.challengerId, displayName: duel.challengerName };
      const acceptor = { userId: msg.userId, displayName: msg.displayName };
      const [winner, loser] = Math.random() < 0.5 ? [challenger, acceptor] : [acceptor, challenger];
      try {
        const booked = await loyaltyRepo.settleDuel(winner, loser, duel.wager);
        if (!booked.ok) {
          if (booked.uncovered.includes(msg.userId)) {
            const own = (await loyaltyRepo.getAccount(msg.userId))?.points ?? 0;
            reply(fmt(strings.builtinRouletteInsufficient(own)), insufficient);
          } else {
            reply(fmt(strings.builtinDuelUncovered(duel.challengerName)), `duel-uncovered:${duel.challengerId}`);
          }
          return true;
        }
      } catch (err) {
        warn("[commands] duel booking failed:", err);
        reply(fmt(strings.builtinDuelFailed()), "duel-failed");
        return true;
      }
      reply(fmt(strings.builtinDuelAccepted(winner.displayName, loser.displayName, duel.wager)));
      return true;
    }

    case "redeem": {
      const code = argsText.trim().split(/\s+/)[0] ?? "";
      if (!code) {
        const { enabled, items } = await loyaltyService.getShop();
        if (!enabled) {
          reply(fmt(strings.builtinRedeemShopDisabled()), "redeem-disabled");
          return true;
        }
        const activeList = items
          .filter((item) => item.enabled)
          .map((item) => `${item.code} (${item.cost})`)
          .join(", ");
        reply(fmt(strings.builtinRedeemUsage(activeList)), "redeem-usage");
        return true;
      }
      const outcome = await loyaltyService.redeemShopItem(msg.userId, msg.displayName, code);
      if (outcome.ok) {
        reply(fmt(strings.builtinRedeemSuccess(outcome.item.title, outcome.item.cost, outcome.balance)));
        if (outcome.item.soundId) void playLoyaltyRewardSound(outcome.item.soundId, outcome.item.title, strings);
      } else if (outcome.reason === "shop-disabled") {
        reply(fmt(strings.builtinRedeemShopDisabled()), "redeem-disabled");
      } else if (outcome.reason === "not-found") {
        reply(fmt(strings.builtinRedeemNotFound(code)), "redeem-not-found");
      } else if (outcome.reason === "insufficient") {
        const acc = await loyaltyRepo.getAccount(msg.userId);
        reply(fmt(strings.builtinRedeemInsufficient(outcome.cost, acc?.points ?? 0)), insufficient);
      }
      return true;
    }

    case "so":
    case "shoutout": {
      const target = argsText.trim().split(/\s+/)[0]?.replace(/^@+/, "").trim() ?? "";
      if (!target || !isTwitchLogin(target)) {
        reply(fmt(strings.builtinShoutoutUsage()));
        return true;
      }
      // Einen Namen, den es nicht gibt, weder verlinken noch ins Overlay setzen. Ist Twitch gerade nicht
      // erreichbar, geht der Link wie bisher raus.
      try {
        await twitchApi.getUserId(target);
      } catch (err) {
        if (err instanceof TwitchUserNotFoundError) {
          reply(fmt(strings.builtinShoutoutUnknown(target)), "so-unknown");
          return true;
        }
        warn("[commands] shoutout target lookup failed:", err);
      }
      triggerShoutoutOverlay(target);
      try {
        await twitchApi.sendShoutout(target);
      } catch (err) {
        warn("[commands] native Twitch shoutout skipped/failed:", err);
      }
      reply(fmt(strings.builtinShoutoutResponse(target)));
      return true;
    }

    case "clip": {
      // Der lokale Clip (OBS-Replay-Puffer, Einstellung) hängt nicht am Twitch-Clip: Er wird auch dann
      // gespeichert, wenn Twitch den Clip ablehnt — mit eigenem Recht und eigenen Grenzen (replay-buffer.ts).
      // Das Ergebnis sieht nur die Streamerin als Hinweis.
      void saveLocalClipIfEnabled(msg.roles)
        .then((outcome) => {
          if (outcome.kind === "saved") toast.success(strings.localClipSaved());
          else if (outcome.kind === "started") toast.warning(strings.localClipBufferStarted());
        })
        .catch((localErr: unknown) => {
          toast.error(strings.localClipFailed(localErr instanceof Error ? localErr.message : String(localErr)));
        });
      try {
        const clip = await twitchApi.createClip();
        triggerClipReplayOverlay(clip.url, msg.displayName);
        reply(fmt(strings.builtinClipCreated(clip.url)));
      } catch (err) {
        const reason = reportFailure("clip", err);
        reply(fmt(strings.builtinClipFailed(reason)), `clip-failed:${reason}`);
      }
      return true;
    }

    case "marker":
    case "kapitel":
    case "chapter": {
      const desc = argsText.trim();
      try {
        await twitchApi.createStreamMarker(desc || undefined);
        reply(fmt(strings.builtinMarkerCreated(desc)));
      } catch (err) {
        reply(fmt(strings.builtinMarkerFailed(reportFailure("marker", err))));
      }
      return true;
    }

    case "replay":
    case "var": {
      try {
        await saveReplayGuarded("chat");
        reply(fmt(strings.builtinReplaySaved()));
      } catch (err) {
        reply(fmt(strings.builtinReplayFailed(reportFailure("replay", err))));
      }
      return true;
    }

    case "raid": {
      const target = argsText.trim().split(/\s+/)[0]?.replace(/^@+/, "").trim() ?? "";
      if (!target || !isTwitchLogin(target)) {
        reply(fmt(strings.builtinRaidUsage()));
        return true;
      }
      try {
        await twitchApi.startRaid(target);
        reply(fmt(strings.builtinRaidStarted(target)));
      } catch (err) {
        reply(fmt(strings.builtinRaidFailed(reportFailure("raid", err))));
      }
      return true;
    }

    case "unraid": {
      try {
        await twitchApi.cancelRaid();
        reply(fmt(strings.builtinRaidCancelled()));
      } catch (err) {
        reply(fmt(strings.builtinRaidFailed(reportFailure("unraid", err))));
      }
      return true;
    }

    default:
      return false;
  }
}

/* ── 4) Timer ───────────────────────────────────────────────────────── */

/** Jede berechtigte Chat-Nachricht zählt für timerMinChatMessages. */
export function noteChatActivity(): void {
  for (const command of useCommandsStore.getState().items) {
    if (command.timerEnabled) {
      chatCounts.set(command.id, (chatCounts.get(command.id) ?? 0) + 1);
    }
  }
}

async function fireTimer(command: CommandWithTimer, nowMs: number): Promise<void> {
  let channelName = "";
  try {
    channelName = (await twitchAuth.loadConfig()).channelName;
  } catch {
    channelName = ""; // Template-Variable bleibt literal — kein erfundener Wert
  }
  const uptimeMs = streamUptimeMs();
  const rendered = renderTemplate(command.response, {
    channel: channelName,
    count: command.count + 1,
    ...(uptimeMs !== null ? { uptime: formatUptime(uptimeMs) } : {}),
    ...(await streamTemplateVars(command.response)),
  });

  try {
    twitchChat.send(neutralizeCommandPrefix(rendered)); // synchron (siehe runCommandForMessage)
  } catch (err) {
    // Kein Commit → nächster Tick versucht es erneut (ehrliche Retry-Semantik).
    warn(`[commands] timer "${command.name}" send failed — not committed:`, err);
    return;
  }

  try {
    // Frischen Stand committen: update() schreibt ALLE Felder (inkl. count) —
    // ein Chat-Commit zwischen Tick-Lesen und Schreiben würde sonst mit dem
    // Tick-Stand überschrieben. Rest-Race (ms-Fenster) ist dokumentiert.
    const fresh = await commandsRepo.get(command.id);
    if (fresh === null) {
      warn(`[commands] timer "${command.name}" was deleted during send — not committed`, null);
      return;
    }
    const committed = await commandsRepo.update({
      ...fresh,
      count: fresh.count + 1,
      timerLastRunAt: timerCommit(nowMs),
    });
    chatCounts.set(command.id, 0);
    // Confirmierter DB-Stand in den Store (statt Voll-Reload, Befund 11.11.).
    patchCommandLocally(committed.id, committed);
  } catch (err) {
    warn(`[commands] timer "${command.name}" commit failed:`, err);
  }
  // Kein Recap-Eintrag: Ein Timer ist keine genutzte Funktion, Statistik und Rückblick zählen nur Aufrufe.
}

/** Stable across restarts, with a different jitter for each committed cycle. */
function timerCycleRandom(commandId: string, lastRunAt: number | null): number {
  const seed = `${commandId}:${lastRunAt ?? "first"}`;
  let hash = 2166136261;
  for (let index = 0; index < seed.length; index += 1) {
    hash = Math.imul(hash ^ seed.charCodeAt(index), 16777619);
  }
  let state = (hash >>> 0) || 1;
  state ^= state << 13;
  state ^= state >>> 17;
  state ^= state << 5;
  return (state >>> 0) / 4294967296;
}

export function getCommandTimerDecision(command: CommandWithTimer, nowMs: number): TimerDecision {
  return timerDue(command, {
    nowMs,
    lastRunAtMs: command.timerLastRunAt,
    firstRunAnchorMs: firstRunAnchors.get(command.id) ?? nowMs,
    chatMessagesSinceLastRun: chatCounts.get(command.id) ?? 0,
    isLive: isStreamLive(),
    rng: () => timerCycleRandom(command.id, command.timerLastRunAt),
  });
}

async function tickTimers(): Promise<void> {
  if (useConnectionStore.getState().twitch.chat.state !== "connected") return;
  const nowMs = Date.now();
  const live = isStreamLive();
  const commands = useCommandsStore.getState().items.filter((command) => command.enabled && command.timerEnabled);
  const waitingForFirstRun = new Set(commands.filter((command) => command.timerLastRunAt === null).map((command) => command.id));
  for (const id of firstRunAnchors.keys()) {
    if (!waitingForFirstRun.has(id)) firstRunAnchors.delete(id);
  }
  for (const command of commands) {
    if (firingTimers.has(command.id) || (command.timerOnlyWhenLive && !live)) continue;
    if (command.timerLastRunAt === null && !firstRunAnchors.has(command.id)) {
      firstRunAnchors.set(command.id, nowMs);
    }
    const decision = getCommandTimerDecision(command, nowMs);
    if (!decision.due) continue;
    firingTimers.add(command.id);
    void fireTimer(command, nowMs).finally(() => {
      firingTimers.delete(command.id);
    });
  }
}

/** Starts one scheduler for the app runtime and returns its cleanup. */
export function startCommandTimers(): () => void {
  timerInterval ??= setInterval(() => void tickTimers(), TIMER_TICK_MS);
  const interval = timerInterval;
  return () => {
    if (timerInterval !== interval) return;
    clearInterval(interval);
    timerInterval = null;
    firstRunAnchors.clear();
  };
}
