/**
 * TTS-Laufzeit (§13/§14, Hooks-Schicht): vier getrennte Signalwege —
 * Chat-Befehl (!tts …), Bits (channel.cheer), Re-Sub-Text (channel.subscription.message) und
 * Kanalpunkte-Redemption (Mapping oder generisches Vorlesen). Die POLICY
 * liegt ausschließlich in core.shouldSpeakTts (via ttsService.checkPolicy):
 * - command/soundboard → Rollenprüfung (minRole) + Nutzer-Cooldown,
 * - bits → minBits (Cheer ohne Text = nichts vorzulesen, kein Ersatztext),
 * - resub → readResubs-Schalter,
 * - reward → readChannelPointRedemptions-Schalter, KEINE Rollenprüfung
 *   (§13: Reward ≠ Chatrolle, getrennte Wege).
 *
 * Ehrlichkeit:
 * - Policy-Ablehnungen (Cooldown/Rolle/Schalter aus) bleiben still — dieselbe
 *   Semantik wie bei Chat-Befehlen (kein Spam, keine Fake-Jobs). enqueue-
 *   Ablehnungen (deaktiviert/Filter/Länge) landen als SICHTBARE failed-Jobs
 *   in der Queue (tts/index.ts).
 * - EventSub trägt keine Chat-Rollen; für bits/reward bewertet die Policy
 *   nach Bits/Schaltern, nicht nach Rollen — „everyone" ändert das Ergebnis
 *   nicht und ist als „Rolle unbekannt" zu lesen.
 * - Geschenkabos (isGift) sprechen wir NICHT an: Der Schenkende ist nicht
 *   der Abonnent, und EventSub liefert hier keinen zuordenbaren Text —
 *   der Alert (use-twitch) bleibt der einzige Weg (§07: nichts erfinden).
 *
 * Route (§14): OBS-Routing-Toggle → „obs-source"; sonst Mithören →
 * „monitoring"; sonst „local-preview" (nur in der App bei Vorschau-
 * Lautstärke hörbar — ehrlicher Fallback, KEIN Stream-Signalweg).
 */

import type {
  ChannelCheerEvent,
  ChannelResubscriptionMessageEvent,
  NormalizedChatMessage,
  RedemptionEvent,
  RewardMapping,
  TtsProviderId,
  TtsRoute,
} from "@cactus/contracts";
import { extractTtsText } from "@cactus/core";
import { ttsService } from "@/services/tts";
import { useSettingsStore } from "@/stores/useSettingsStore";
import { runtimeStrings } from "./runtime-strings";

/**
 * Reward-Mappings speichern providerId als freien String (DB-Spalte) —
 * für enqueue wird auf die Vertrags-Union verengt. Unbekannter Wert →
 * Override wird IGNORIERT (Standard-Provider greift) + ehrliche Warnung,
 * kein stiller Fake-Provider.
 */
const KNOWN_TTS_PROVIDERS: readonly TtsProviderId[] = [
  "system",
  "webspeech",
  "elevenlabs",
  "polly",
  "piper",
];

function narrowProviderId(value: string): TtsProviderId | undefined {
  const known = KNOWN_TTS_PROVIDERS.find((id) => id === value);
  if (known === undefined) {
    console.warn(`[tts] unknown provider override "${value}" — ignoring, using default provider`);
  }
  return known;
}

function preferredRoute(): TtsRoute {
  const audio = useSettingsStore.getState().settings?.audio;
  if (audio?.obsRoutingEnabled === true) return "obs-source";
  if (audio?.monitoringEnabled === true) return "monitoring";
  return "local-preview";
}

/** !tts/!speak/!say-Nachricht → gesprochen (Policy: minRole + Cooldown). */
export function runTtsForChatMessage(msg: NormalizedChatMessage): void {
  const settings = ttsService.getSettings();
  const text = extractTtsText(msg.text, settings.commandNames);
  if (text === null || text === "") return; // kein TTS-Befehl → still

  const policy = ttsService.checkPolicy({
    source: "command",
    senderRoles: msg.roles,
    senderUserId: msg.userId,
  });
  if (!policy.allowed) return;

  ttsService.enqueue({
    text,
    source: "command",
    route: preferredRoute(),
    requestedBy: { userId: msg.userId, displayName: msg.displayName },
  });
}

/** Cheer mit Nachrichtstext → gesprochen (Policy: minBits + Cooldown). */
export function runTtsForCheer(event: ChannelCheerEvent): void {
  const text = event.message.trim();
  if (text === "") return; // Bits ohne Text: nichts vorzulesen (nichts erfinden)

  const policy = ttsService.checkPolicy({
    source: "bits",
    senderRoles: ["everyone"], // EventSub ohne Rolleninfo — Bits-Pfad prüft minBits
    bits: event.bits,
    senderUserId: event.userId,
  });
  if (!policy.allowed) return;

  ttsService.enqueue({
    text,
    source: "bits",
    route: preferredRoute(),
    requestedBy: { userId: event.userId, displayName: event.userName },
  });
}

/** The message shared by the subscriber goes through the regular TTS filters. */
export function runTtsForResubscription(event: ChannelResubscriptionMessageEvent): void {
  const policy = ttsService.checkPolicy({
    source: "resub",
    senderRoles: ["subscriber"],
    senderUserId: event.userId,
  });
  if (!policy.allowed) return;

  ttsService.enqueue({
    text: event.message,
    source: "resub",
    route: preferredRoute(),
    requestedBy: { userId: event.userId, displayName: event.userName },
  });
}

/**
 * Kanalpunkte-Redemption: explizites TTS-Mapping gewinnt (mit Overrides aus
 * dem Mapping); ohne Mapping wird NUR vorhandener Zuschauertext generisch
 * vorgelesen. Beide Wege gattet die Policy am readChannelPointRedemptions-
 * Schalter (ein Schalter für alle Redemption-Ansagen — keine Nebenwege).
 */
export function runTtsForRedemption(
  event: RedemptionEvent,
  mappings: readonly RewardMapping[],
): void {
  const mapping = mappings.find(
    (m) => m.rewardId === event.rewardId && m.enabled && m.kind === "tts",
  );

  let text: string;
  if (mapping !== undefined) {
    const userInput = (event.userInput ?? "").trim();
    text = userInput !== "" ? userInput : runtimeStrings().redemptionNoText(event.rewardTitle);
  } else {
    text = (event.userInput ?? "").trim();
    if (text === "") return; // kein Mapping, kein Text → nichts Ehrliches vorzulesen
  }

  const policy = ttsService.checkPolicy({
    source: "reward",
    senderRoles: ["everyone"], // Reward-Pfad prüft keine Rollen (§13)
    senderUserId: event.userId,
  });
  if (!policy.allowed) return;

  const overrides = mapping?.ttsOverrides;
  const providerOverride =
    overrides?.providerId !== undefined ? narrowProviderId(overrides.providerId) : undefined;
  ttsService.enqueue({
    text,
    source: "reward",
    route: preferredRoute(),
    requestedBy: { userId: event.userId, displayName: event.userName },
    ...(overrides !== undefined
      ? {
          overrides: {
            ...(providerOverride !== undefined ? { providerId: providerOverride } : {}),
            ...(overrides.voiceId !== undefined ? { voiceId: overrides.voiceId } : {}),
            ...(overrides.announceName !== undefined ? { announceName: overrides.announceName } : {}),
          },
        }
      : {}),
  });
}
