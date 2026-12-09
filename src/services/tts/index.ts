/**
 * ttsService (§13/§14): Einstellungen, Policy, Queue-Zugang und Ausführung.
 *
 * Grundsätze:
 * - enqueue ist SYNCHRON und liefert TtsJob | null — Ablehnungen (deaktiviert,
 *   Filter, Limit) werden als SICHTBARE failed-Jobs in die Queue gestellt
 *   (nie still verworfen, §06/§13). Zu langer Text wird ABGELEHNT, nicht gekürzt.
 * - Drei Signalwege (§14), pro Job genau einer, niemals vermischt:
 *   local-preview (Webview-Test), obs-source (Gateway-Route "audio" →
 *   Browser-Audioquelle "Cactus"), monitoring (eigenes Mithören im Webview).
 * - „done" auf der OBS-Route = die Browserquelle hat das Ende gemeldet.
 *   Der Test in OBS bestätigt, ob der Ton auf der gewünschten Spur ankommt.
 * - Echte Terminalereignisse statt simulierter Sprechzeiten (queue.ts).
 * - Persistenz (tts_history) und Recap sind Sekundäreffekte: ihr Scheitern
 *   macht einen gesprochenen Job nicht nachträglich zum Fehler (§06) —
 *   Warnung statt Wurf. Die Live-Zustände führt die Queue im Speicher.
 * - Webspeech-Adapter: Ergänzung zur §4.9-Map (Vertrags-Provider ohne
 *   Audio-Pfad), im Standbericht dokumentiert.
 */

import {
  ROLE_HIERARCHY,
  TTS_DEFAULTS,
  TTS_PROVIDER_SECRETS,
  type ChatRole,
  type LocalTtsVoiceInfo,
  type TtsEngineInfo,
  type TtsJob,
  type TtsJobSource,
  type TtsProviderId,
  type TtsProviderSettings,
  type TtsRoute,
  type TtsSettings,
} from "@cactus/contracts";
import { containsTerm, filterTtsText, shouldSpeakTts, type TtsPolicyResult } from "@cactus/core";
import { recordRecapEventSafely } from "@/services/community/recap";
import { getDb, newId, settingsRepo } from "@/services/database";
import { reportStorageFailure } from "@/services/database/storage-health";
import { errorHasMarker } from "@/services/ipc";
import {
  ttsQueue,
  type TtsExecution,
  type TtsExecutionResult,
  type TtsProviderAdapter,
  type TtsQueueSnapshot,
  type TtsSynthesizeContext,
} from "./queue";
import { playInWebview, playObsAudio, readAudioFlags } from "./routing";
import { elevenlabsAdapter } from "./providers/elevenlabs";
import { TTS_CANCELLED_MARKER, listLocalEngines, listLocalVoices } from "./providers/local";
import { piperAdapter } from "./providers/piper";
import { pollyAdapter } from "./providers/polly";
import { systemAdapter } from "./providers/system";
import { webspeechAdapter } from "./providers/webspeech";
import { isWindows } from "@/lib/os";

/** Registrierter Settings-Key (§10) — derselbe Blob-Legacy-Ort wie im securityService. */
const SETTINGS_KEY = "tts.settings";
/** Moderations-Blacklist für den TTS-Filter ableiten (blockierte Begriffe, §13). */
const MODERATION_RULES_KEY = "moderation.rules";

/** Vollständiges Adapter-Register — Record mit Literal-Union bleibt indexsicher. */
const ADAPTERS: Record<TtsProviderId, TtsProviderAdapter> = {
  system: systemAdapter,
  webspeech: webspeechAdapter,
  elevenlabs: elevenlabsAdapter,
  polly: pollyAdapter,
  piper: piperAdapter,
};

const PROVIDER_IDS = Object.keys(ADAPTERS) as TtsProviderId[];

// --------------------------------------------------------------- Modulzustand

let cachedSettings: TtsSettings | null = null;
let cachedBlockedTerms: string[] | null = null;
/** Cooldown-Gedächtnis pro Nutzer (Epoch-ms des letzten GESPROCHENEN TTS). */
const lastSpokenAtMs = new Map<string, number>();
/** Voice-Overrides pro Job (Reward-Mappings) — TtsJob hat kein Override-Feld. */
const voiceOverrides = new Map<string, string>();

// --------------------------------------------------------------- Settings

function num(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function bool(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function obj(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** Referenz-Defaults (§13) — Secret-Key-Namen aus der Registry (§10). */
function defaultSettings(): TtsSettings {
  return {
    enabled: TTS_DEFAULTS.enabled,
    maxChars: TTS_DEFAULTS.maxChars,
    minBits: TTS_DEFAULTS.minBits,
    announceName: TTS_DEFAULTS.announceName,
    minRole: TTS_DEFAULTS.minRole,
    cooldownSeconds: TTS_DEFAULTS.cooldownSeconds,
    commandNames: [...TTS_DEFAULTS.commandNames],
    readChannelPointRedemptions: false,
    readResubs: false,
    // „system“ ist eSpeak. Das bringt Windows nicht mit, dort sprechen die Stimmen der WebView.
    provider: isWindows() ? "webspeech" : "system",
    providers: {
      system: {},
      elevenlabs: { apiKeySecretKey: TTS_PROVIDER_SECRETS.elevenlabsApiKey },
      polly: {
        accessKeyIdSecretKey: TTS_PROVIDER_SECRETS.pollyAccessKeyId,
        secretAccessKeySecretKey: TTS_PROVIDER_SECRETS.pollySecretAccessKey,
      },
      piper: { tokenSecretKey: TTS_PROVIDER_SECRETS.piperToken },
    },
  };
}

function normalizeProviders(raw: unknown, base: TtsProviderSettings): TtsProviderSettings {
  const v = obj(raw);
  const sys = obj(v.system);
  const el = obj(v.elevenlabs);
  const polly = obj(v.polly);
  const piper = obj(v.piper);
  return {
    system: {
      ...(typeof sys.voiceName === "string" ? { voiceName: sys.voiceName } : {}),
      ...(typeof sys.rate === "number" && Number.isFinite(sys.rate) ? { rate: sys.rate } : {}),
      ...(typeof sys.pitch === "number" && Number.isFinite(sys.pitch) ? { pitch: sys.pitch } : {}),
      ...(typeof sys.volume === "number" && Number.isFinite(sys.volume)
        ? { volume: sys.volume }
        : {}),
    },
    elevenlabs: {
      ...(typeof el.voiceId === "string" ? { voiceId: el.voiceId } : {}),
      ...(typeof el.model === "string" ? { model: el.model } : {}),
      apiKeySecretKey: base.elevenlabs.apiKeySecretKey,
    },
    polly: {
      ...(typeof polly.region === "string" ? { region: polly.region } : {}),
      ...(typeof polly.voiceId === "string" ? { voiceId: polly.voiceId } : {}),
      ...(polly.engine === "standard" || polly.engine === "neural"
        ? { engine: polly.engine }
        : {}),
      accessKeyIdSecretKey: base.polly.accessKeyIdSecretKey,
      secretAccessKeySecretKey: base.polly.secretAccessKeySecretKey,
    },
    piper: {
      ...(typeof piper.endpointUrl === "string" ? { endpointUrl: piper.endpointUrl } : {}),
      ...(typeof piper.model === "string" ? { model: piper.model } : {}),
      tokenSecretKey: base.piper.tokenSecretKey,
    },
  };
}

/**
 * Defekter Blob → Wurf (sichtbarer Lesefehler, nie stille Defaults, §06).
 * Fehlende Felder → Defaults; eine LEERE commandNames-Liste bleibt gültig
 * (Nutzer kann TTS-Befehle bewusst abschalten).
 */
function normalizeSettings(raw: unknown): TtsSettings {
  if (raw === undefined || raw === null) return defaultSettings();
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(`settings key "${SETTINGS_KEY}" does not hold a TTS settings object`);
  }
  const v = raw as Record<string, unknown>;
  const base = defaultSettings();
  return {
    enabled: bool(v.enabled, base.enabled),
    maxChars: num(v.maxChars, base.maxChars),
    minBits: num(v.minBits, base.minBits),
    announceName: bool(v.announceName, base.announceName),
    minRole:
      typeof v.minRole === "string" && v.minRole in ROLE_HIERARCHY
        ? (v.minRole as ChatRole)
        : base.minRole,
    cooldownSeconds: num(v.cooldownSeconds, base.cooldownSeconds),
    commandNames: Array.isArray(v.commandNames)
      ? v.commandNames.filter((n): n is string => typeof n === "string" && n.trim() !== "")
      : [...TTS_DEFAULTS.commandNames],
    readChannelPointRedemptions: bool(
      v.readChannelPointRedemptions,
      base.readChannelPointRedemptions,
    ),
    readResubs: bool(v.readResubs, base.readResubs),
    provider: PROVIDER_IDS.find((id) => id === v.provider) ?? base.provider,
    providers: normalizeProviders(v.providers, base.providers),
  };
}

/**
 * Best-Effort-Ableitung gesperrter Begriffe aus der Moderations-Blacklist
 * (§13). Defekte Regel-Einträge werden ÜBERSPRUNGEN — die Regelliste selbst
 * validiert der moderationService streng; der Filter darf daran nicht hängen.
 */
function extractBlacklistTerms(rulesValue: unknown): string[] {
  if (!Array.isArray(rulesValue)) return [];
  const terms: string[] = [];
  for (const raw of rulesValue) {
    const rule = obj(raw);
    if (rule.kind !== "blacklist" || rule.enabled !== true) continue;
    const params = obj(rule.params);
    if (!Array.isArray(params.terms)) continue;
    for (const term of params.terms) {
      if (typeof term === "string" && term.trim() !== "") terms.push(term.trim());
    }
  }
  return terms;
}

// --------------------------------------------------------------- Persistenz (Sekundäreffekte)

async function persistJobInsert(job: TtsJob): Promise<void> {
  try {
    const db = await getDb();
    await db.execute(
      `INSERT INTO tts_history (
         job_id, text, state, source, route, provider_id,
         requested_by, error, queued_at_ms, started_at_ms, ended_at_ms
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        job.jobId,
        job.text,
        job.state,
        job.source,
        job.route,
        job.providerId,
        job.requestedBy ? JSON.stringify(job.requestedBy) : null,
        job.error ?? null,
        job.queuedAtMs,
        job.startedAtMs ?? null,
        job.endedAtMs ?? null,
      ],
    );
  } catch (err) {
    // Primäraktion ist die Sprache, nicht die Historie — kein Wurf (§06), aber
    // der Verlust wird gezählt und ist über die Storage-Diagnostik sichtbar.
    reportStorageFailure("tts_history.insert", err);
  }
}

async function persistJobUpdate(job: TtsJob): Promise<void> {
  try {
    const db = await getDb();
    await db.execute(
      "UPDATE tts_history SET state = ?, error = ?, started_at_ms = ?, ended_at_ms = ? WHERE job_id = ?",
      [job.state, job.error ?? null, job.startedAtMs ?? null, job.endedAtMs ?? null, job.jobId],
    );
  } catch (err) {
    reportStorageFailure("tts_history.update", err);
  }
}

// --------------------------------------------------------------- Letzte Prüfung vor dem Anbieter

/**
 * Prüft die FERTIGE Ansage (Name inklusive) gegen den jetzt gespeicherten Regelsatz und das Längenlimit (Audit
 * M12): Die Regeln können sich seit dem Einreihen geändert haben, und den Anzeigenamen bestimmt der Zuschauer.
 * Liefert den Ablehnungsgrund oder `null`; ein Lesefehler wirft, dann wird nichts gesprochen.
 */
async function announcementProblem(spoken: string): Promise<string | null> {
  const all = await settingsRepo.getAll();
  cachedBlockedTerms = extractBlacklistTerms(all[MODERATION_RULES_KEY]);
  const lower = spoken.toLowerCase();
  if (cachedBlockedTerms.some((term) => containsTerm(lower, term.toLowerCase()))) return "blocked content";
  const { maxChars } = ttsService.getSettings();
  if (spoken.length > maxChars) {
    return `announcement too long (max ${maxChars} characters including the name) — rejected, not truncated (§13)`;
  }
  return null;
}

// --------------------------------------------------------------- Ausführung

/**
 * Ausführungsfabrik der Queue: wählt den Signalweg des Jobs und liefert ein
 * ehrliches TtsExecutionResult. Abbruch (stop) gewinnt gegen jeden Ausgang.
 */
function startExecution(job: TtsJob): TtsExecution {
  const controller = new AbortController();
  const stopped = (): boolean => controller.signal.aborted;
  let stopHandle: (() => void) | null = null;

  const finished: Promise<TtsExecutionResult> = (async () => {
    try {
      const problem = await announcementProblem(job.text);
      if (stopped()) return { state: "aborted" };
      if (problem !== null) return { state: "failed", error: problem };
      const adapter = ADAPTERS[job.providerId];
      const override = voiceOverrides.get(job.jobId);
      const ctx: TtsSynthesizeContext = {
        settings: ttsService.getSettings(),
        signal: controller.signal,
        ...(override !== undefined ? { voiceIdOverride: override } : {}),
      };

      // ---- Signalweg 2: OBS-Browser-Audioquelle "Cactus" (§14)
      if (job.route === "obs-source") {
        if (!adapter.synthesizeAudio) {
          return {
            state: "failed",
            error: `provider "${job.providerId}" cannot produce transferable audio for the OBS route (§14)`,
          };
        }
        const audio = await adapter.synthesizeAudio(job.text, ctx);
        if (stopped()) return { state: "aborted" };
        await playObsAudio(job, audio, controller.signal);
        return stopped() ? { state: "aborted" } : { state: "done" };
      }

      // ---- Signalwege 1+3: local-preview / monitoring (hörbar im Webview)
      const flags = await readAudioFlags();
      if (job.route === "monitoring" && !flags.monitoringEnabled) {
        return {
          state: "failed",
          error: "monitoring is disabled — enable it under Settings → Audio (§14)",
        };
      }
      if (stopped()) return { state: "aborted" };

      // Direkt-Sprache ohne Audiodaten (webspeech): nur hier möglich.
      if (adapter.speakLocal) {
        const speech = adapter.speakLocal(job.text, ctx);
        stopHandle = () => speech.stop();
        await speech.finished;
        return stopped() ? { state: "aborted" } : { state: "done" };
      }

      if (!adapter.synthesizeAudio) {
        return { state: "failed", error: `provider "${job.providerId}" has no playback path` };
      }
      const audio = await adapter.synthesizeAudio(job.text, ctx);
      if (stopped()) return { state: "aborted" };
      // Monitoring = volles Mithören; Vorschau respektiert previewVolume (§14).
      const volume = job.route === "monitoring" ? 1 : flags.previewVolume;
      const playback = playInWebview(audio, volume, flags.outputDeviceId);
      stopHandle = () => playback.stop();
      const outcome = await playback.finished;
      if (outcome.kind === "stopped" || stopped()) return { state: "aborted" };
      if (outcome.kind === "error") {
        return { state: "failed", error: outcome.error ?? "audio playback failed" };
      }
      return { state: "done" };
    } catch (err) {
      if (stopped()) return { state: "aborted" };
      // Rust-Cancel-Marke (espeak) = gewollter Abbruch, kein Fehler (§13).
      if (errorHasMarker(err, TTS_CANCELLED_MARKER)) return { state: "aborted" };
      return { state: "failed", error: err instanceof Error ? err.message : String(err) };
    } finally {
      voiceOverrides.delete(job.jobId);
    }
  })();

  return {
    finished,
    stop() {
      controller.abort();
      stopHandle?.();
    },
  };
}

// --------------------------------------------------------------- Verdrahtung

ttsQueue.configure(startExecution);
const historyWrites = new Map<string, Promise<void>>();
ttsQueue.onAccept((job) => {
  historyWrites.set(job.jobId, persistJobInsert(job));
});
ttsQueue.onTerminal((job) => {
  // Override auch für Jobs aufräumen, die NIE ausgeführt wurden (queued →
  // aborted/cancelled): startExecution räumt nur im eigenen finally auf.
  voiceOverrides.delete(job.jobId);
  const inserted = historyWrites.get(job.jobId);
  historyWrites.delete(job.jobId);
  void (inserted ?? Promise.resolve()).then(() => persistJobUpdate(job));
  if (job.state === "done") {
    const atMs = job.endedAtMs ?? Date.now();
    // Recap ist ein Sekundäreffekt (recordRecapEventSafely wirft nie).
    void recordRecapEventSafely({
      kind: "tts-spoken",
      textLength: job.text.length,
      providerId: job.providerId,
      atMs,
    });
    // Cooldown zählt ab GESPROCHENEM TTS pro Nutzer (§13).
    if (job.requestedBy) lastSpokenAtMs.set(job.requestedBy.userId, atMs);
  }
});

// --------------------------------------------------------------- Service-API

export interface TtsEnqueueRequest {
  text: string;
  source: TtsJobSource;
  /** Default "obs-source" (normaler Chat-/Reward-Pfad, §14). */
  route?: TtsRoute;
  requestedBy?: { userId: string; displayName: string };
  /** Reward-Mapping-Overrides (§13: Reward ≠ Chatrolle, getrennte Wege). */
  overrides?: {
    providerId?: TtsProviderId;
    voiceId?: string;
    announceName?: boolean;
  };
}

export const ttsService = {
  /** Lädt Settings + Moderations-Blacklist; Lesefehler werden GEWORFEN (§06). */
  async loadSettings(): Promise<TtsSettings> {
    const all = await settingsRepo.getAll();
    const settings = normalizeSettings(all[SETTINGS_KEY]);
    cachedSettings = settings;
    cachedBlockedTerms = extractBlacklistTerms(all[MODERATION_RULES_KEY]);
    return settings;
  },

  /**
   * Speichert Settings (normalisiert); wirft bei Schreibfehler — die Seite
   * behält den Entwurf und zeigt den Fehler (§06: Toast erst nach Persistenz).
   */
  async saveSettings(settings: TtsSettings): Promise<void> {
    const normalized = normalizeSettings(settings);
    await settingsRepo.setMany([
      [SETTINGS_KEY, normalized as unknown as Record<string, unknown>],
    ]);
    cachedSettings = normalized;
  },

  /**
   * Synchroner Zugriff auf den Settings-Stand. Vor dem ersten loadSettings
   * gelten die Referenz-Defaults (§13) — der App-Start lädt die Settings,
   * enqueue davor wäre ein Produktfehler, kein Datenverlust.
   */
  getSettings(): TtsSettings {
    return cachedSettings ?? defaultSettings();
  },

  /** Lokale Engines (espeak-ng/espeak) — ehrliche Verfügbarkeit, kein Fake. */
  listEngines(): Promise<TtsEngineInfo[]> {
    return listLocalEngines();
  },

  /** System-Stimmen der aktiven eSpeak-Engine (leer, wenn keine Engine installiert). */
  listVoices(): Promise<LocalTtsVoiceInfo[]> {
    return listLocalVoices();
  },

  /**
   * SYNCHRONER Enqueue (Consumer rufen ohne await auf): liefert den Job oder
   * null — Ablehnungen stehen als failed-Jobs SICHTBAR in der Queue (§13).
   */
  enqueue(req: TtsEnqueueRequest): TtsJob | null {
    const settings = ttsService.getSettings();
    const providerId = req.overrides?.providerId ?? settings.provider;
    // Ohne ausdrücklichen Weg (Aktionen): an die OBS-Quelle, außer die Stimme kann nur hier sprechen (WebSpeech).
    const route: TtsRoute = req.route ?? (ADAPTERS[providerId]?.speakLocal ? "local-preview" : "obs-source");
    const announceName = req.overrides?.announceName ?? settings.announceName;
    const text = typeof req.text === "string" ? req.text : "";
    const base = {
      text,
      source: req.source,
      route,
      providerId,
      ...(req.requestedBy ? { requestedBy: req.requestedBy } : {}),
    };

    if (!settings.enabled) {
      ttsQueue.reject(base, "TTS is disabled (Settings → TTS)");
      return null;
    }

    const filtered = filterTtsText(text, {
      maxChars: settings.maxChars,
      blockUrls: true,
      blockedTerms: cachedBlockedTerms ?? undefined,
    });
    if (!filtered.ok) {
      const reason =
        filtered.reason === "too-long"
          ? `text too long (max ${settings.maxChars} characters) — rejected, not truncated (§13)`
          : filtered.reason === "blocked-content"
            ? "blocked content"
            : "empty text";
      ttsQueue.reject(base, reason);
      return null;
    }

    const spoken =
      announceName && req.requestedBy
        ? `${req.requestedBy.displayName}: ${filtered.text}`
        : filtered.text;
    // Job-ID VOR accept() vergeben und den Override sofort registrieren:
    // accept() pumpt synchron, startExecution liest voiceOverrides also noch im
    // selben Tick (Befund 11.11.). Danach gesetzt, sprach ein Reward mit
    // Voice-Override die Standard-Stimme — und zwar genau dann, wenn die Queue
    // leer war (bei voller Queue galt der Override) → nicht deterministisch.
    const jobId = newId();
    const voiceId = req.overrides?.voiceId;
    if (voiceId) voiceOverrides.set(jobId, voiceId);
    const job = ttsQueue.accept({ ...base, text: spoken, jobId });
    return job.state === "failed" ? null : job;
  },

  /** Abbruch (idempotent); die Queue settled den Job als "aborted". */
  async cancel(jobId: string): Promise<void> {
    ttsQueue.cancel(jobId);
  },

  /** Snapshot-Abo (sofortiger erster Snapshot); Rückgabe = Unsubscribe. */
  subscribe(listener: (snap: TtsQueueSnapshot) => void): () => void {
    return ttsQueue.subscribe(listener);
  },

  /**
   * Reine Policy-Prüfung für Chat-/Event-Pfade (§13): Rolle, Bits, Cooldown,
   * Reward-/Resub-Schalter. Die Entscheidung liegt bei shouldSpeakTts (core).
   */
  checkPolicy(input: {
    source: TtsJobSource;
    senderRoles: ChatRole[];
    bits?: number;
    senderUserId?: string;
  }): TtsPolicyResult {
    const settings = ttsService.getSettings();
    const last =
      input.senderUserId !== undefined ? lastSpokenAtMs.get(input.senderUserId) : undefined;
    return shouldSpeakTts({
      source: input.source,
      settings,
      senderRoles: input.senderRoles,
      ...(input.bits !== undefined ? { bits: input.bits } : {}),
      ...(last !== undefined ? { lastSpokenAtMs: last } : {}),
      nowMs: Date.now(),
      ...(input.senderUserId !== undefined ? { senderUserId: input.senderUserId } : {}),
    });
  },
};
