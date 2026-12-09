import { describe, expect, it } from "vitest";
import { TTS_DEFAULTS, type TtsSettings } from "@cactus/contracts";
import { extractTtsText, shouldSpeakTts } from "./tts-policy";

const NOW = 1_700_000_000_000;

function settings(overrides: Partial<TtsSettings> = {}): TtsSettings {
  return {
    enabled: true,
    maxChars: TTS_DEFAULTS.maxChars,
    minBits: TTS_DEFAULTS.minBits,
    announceName: TTS_DEFAULTS.announceName,
    minRole: TTS_DEFAULTS.minRole, // "vip" — umfasst dokumentiert auch Subscriber
    cooldownSeconds: TTS_DEFAULTS.cooldownSeconds,
    commandNames: [...TTS_DEFAULTS.commandNames],
    readChannelPointRedemptions: true,
    readResubs: true,
    provider: "system",
    providers: {
      system: {},
      elevenlabs: { apiKeySecretKey: "tts.elevenlabs.apiKey" },
      polly: { accessKeyIdSecretKey: "tts.polly.accessKeyId", secretAccessKeySecretKey: "tts.polly.secretAccessKey" },
      piper: { tokenSecretKey: "tts.piper.token" },
    },
    ...overrides,
  };
}

describe("Bits-Trigger (§13: Referenz-Minimum 50)", () => {
  it("49 Bits werden abgelehnt", () => {
    const r = shouldSpeakTts({ source: "bits", settings: settings(), senderRoles: ["everyone"], bits: 49, nowMs: NOW });
    expect(r.allowed).toBe(false);
    expect(r.reason).toBe("insufficient-bits");
  });

  it("exakt 50 Bits (Grenzwert) werden angenommen", () => {
    const r = shouldSpeakTts({ source: "bits", settings: settings(), senderRoles: ["everyone"], bits: 50, nowMs: NOW });
    expect(r.allowed).toBe(true);
  });
});

describe("Reward-Zugang ist ein eigener Weg (§13)", () => {
  it("Reward-Redemption passiert OHNE Chat-Rollenprüfung — Mod-Grenze des Chatbefehls sperrt die Belohnung nicht", () => {
    const s = settings({ minRole: "moderator" });
    const r = shouldSpeakTts({ source: "reward", settings: s, senderRoles: ["everyone"], nowMs: NOW });
    expect(r.allowed).toBe(true);
  });

  it("globale Freigabe „Kanalpunkte-Belohnungen vorlesen“ aus → abgelehnt", () => {
    const r = shouldSpeakTts({
      source: "reward",
      settings: settings({ readChannelPointRedemptions: false }),
      senderRoles: ["everyone"],
      nowMs: NOW,
    });
    expect(r.allowed).toBe(false);
    expect(r.reason).toBe("redemptions-disabled");
  });
});

describe("Chat-Befehl: Rolle + Cooldown", () => {
  it("Mindestrolle VIP: Subscriber passiert (dokumentierte Gleichgewichtung), everyone nicht", () => {
    const s = settings();
    expect(shouldSpeakTts({ source: "command", settings: s, senderRoles: ["subscriber"], nowMs: NOW }).allowed).toBe(true);
    const denied = shouldSpeakTts({ source: "command", settings: s, senderRoles: ["everyone"], nowMs: NOW });
    expect(denied.allowed).toBe(false);
    expect(denied.reason).toBe("role");
  });

  it("Cooldown 15 s pro Nutzer", () => {
    const s = settings();
    const r = shouldSpeakTts({
      source: "command",
      settings: s,
      senderRoles: ["vip"],
      senderUserId: "u1",
      lastSpokenAtMs: NOW - 14_000,
      nowMs: NOW,
    });
    expect(r.allowed).toBe(false);
    expect(r.reason).toBe("cooldown");
    expect(r.cooldownRemainingMs).toBe(1_000);
  });

  it("globale TTS-Freigabe aus → alles (außer nichts) bleibt aus", () => {
    const r = shouldSpeakTts({ source: "command", settings: settings({ enabled: false }), senderRoles: ["broadcaster"], nowMs: NOW });
    expect(r.allowed).toBe(false);
    expect(r.reason).toBe("disabled");
  });
});

describe("Preview-Pfad (§14: lokale Vorschau unabhängig vom Routing)", () => {
  it("Preview umgeht Rolle und Cooldown, bleibt aber an die globale Freigabe gebunden", () => {
    expect(shouldSpeakTts({ source: "preview", settings: settings(), senderRoles: ["everyone"], nowMs: NOW }).allowed).toBe(true);
    expect(
      shouldSpeakTts({ source: "preview", settings: settings({ enabled: false }), senderRoles: ["everyone"], nowMs: NOW }).allowed,
    ).toBe(false);
  });
});

describe("extractTtsText — !tts/!speak/!say teilen dieselbe Policy (§13)", () => {
  it("liest den nachfolgenden Text für alle drei Trigger aus", () => {
    expect(extractTtsText("!tts hallo welt", ["tts", "speak", "say"])).toBe("hallo welt");
    expect(extractTtsText("!speak hi", ["tts", "speak", "say"])).toBe("hi");
    expect(extractTtsText("!SAY hi", ["tts", "speak", "say"])).toBe("hi");
  });

  it("nur Trigger ohne Text → leerer String (Produkt entscheidet, ob gesprochen wird)", () => {
    expect(extractTtsText("!tts", ["tts", "speak", "say"])).toBe("");
  });

  it("unbekannter Trigger oder kein Befehl → null", () => {
    expect(extractTtsText("!discord", ["tts", "speak", "say"])).toBeNull();
    expect(extractTtsText("hallo !tts", ["tts", "speak", "say"])).toBeNull();
  });
});
