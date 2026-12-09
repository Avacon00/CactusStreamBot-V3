/**
 * Scope-Hygiene des Device-Flows (§11: "API-Rechte nur für jeweils aktivierte
 * Funktionen anfordern", Audit 07).
 *
 * Die Erstanmeldung beantragt nur die Basis: Chat, Kanalpunkte und die Lese-Rechte
 * der Basis-Ereignisse. Verwaltungsrechte (Moderation, Raids, Titel …) kommen je
 * Funktion dazu (FEATURE_SCOPES) und bleiben bei einer erneuten Anmeldung desselben
 * Kontos erhalten, damit nichts ausfällt. Festgenagelt wird hier die Liste im
 * Ganzen: jeder Eintrag braucht einen realen Aufruf oder ein Abo, sonst gehört er
 * nicht in einen Token.
 * - raus: moderation:read (kein GET-Moderation-Endpunkt in V3),
 *   clips:edit (keine Clip-Erstellung), channel:read:stream (Twitch führt den
 *   Scope nicht, und GET streams verlangt laut Doku keinen Scope).
 * - Gruppe chat-commands: Slash-Befehle des App-Chats (Rollen, Werbung, Verwarnen, Überwachen, Farbe, Flüstern,
 *   Blockieren, Anheften). channel:manage:moderators deckt auch die Moderatoren-Liste ab.
 * - channel:manage:polls / channel:manage:predictions: V3 startet, beendet bzw.
 *   sperrt und löst offizielle Umfragen/Vorhersagen auf (Helix POST/PATCH).
 * - moderator:read:followers, ohne den channel.follow v2 scheitert.
 *   channel.subscription.gift braucht channel:read:subscriptions.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isRegisteredSettingsKey, OPTIONAL_TWITCH_FEATURES } from "@cactus/contracts";

const { settings, secrets } = vi.hoisted(() => ({
  settings: new Map<string, unknown>(),
  secrets: new Map<string, string>(),
}));

vi.mock("@/services/database", () => ({
  settingsRepo: {
    getAll: async () => Object.fromEntries(settings),
    setMany: async (entries: Array<[string, unknown]>) => {
      for (const [key, value] of entries) settings.set(key, value);
    },
  },
}));
vi.mock("@/services/security", () => ({
  securityService: {
    decryptSecret: async (key: string) => secrets.get(key) ?? null,
    encryptSecret: async (key: string, value: string) => {
      secrets.set(key, value);
    },
  },
}));

import { tokenImportError } from "@/components/settings/token-source-choice";
import { deviceFlowScopes, TOKEN_GENERATOR_CLIENT_ID, TwitchTokenOriginError, TwitchTokenRejected, twitchAuth } from "./auth";
import { suggestSlashCommands } from "./slash-commands";

const GENERATOR_REFRESH_URL = "https://twitchtokengenerator.com/api/v2/tokens/refresh";
const TWITCH_REFRESH_URL = "https://id.twitch.tv/oauth2/token";

/** Alle Rechte zusammen (Basis + alle Funktionen): so viele hat der Device-Flow früher auf einmal angefordert. */
const ALL_SCOPES = [
  "chat:read",
  "chat:edit",
  "channel:read:redemptions",
  "moderator:manage:chat_messages",
  "moderator:manage:banned_users",
  "moderator:manage:automod",
  "moderator:manage:automod_settings",
  "moderator:manage:unban_requests",
  "moderator:manage:shield_mode",
  "moderator:manage:shoutouts",
  "moderator:manage:chat_settings",
  "moderator:manage:announcements",
  "moderator:read:automod_settings",
  "channel:read:polls",
  "channel:read:predictions",
  "channel:manage:polls",
  "channel:manage:predictions",
  "clips:edit",
  "channel:manage:broadcast",
  "channel:manage:moderators",
  "channel:manage:vips",
  "channel:edit:commercial",
  "moderator:manage:warnings",
  "moderator:manage:suspicious_users",
  "user:manage:chat_color",
  "user:manage:whispers",
  "user:manage:blocked_users",
  "user:write:chat",
  "channel:read:subscriptions",
  "bits:read",
  "moderator:read:followers",
  "channel:manage:raids",
  "channel:read:hype_train",
  "channel:read:ads",
];

/** Was die Erstanmeldung bekommt: nur Chat, Kanalpunkte und Lese-Rechte der Basis-Ereignisse. */
const BASE_SCOPES = [
  "chat:read",
  "chat:edit",
  "channel:read:redemptions",
  "channel:read:subscriptions",
  "bits:read",
  "moderator:read:followers",
  "channel:read:hype_train",
  "channel:read:ads",
];

const DEVICE_START = {
  device_code: "device",
  user_code: "code",
  verification_uri: "https://www.twitch.tv/activate",
  interval: 1,
};

/** Startet den Flow und liefert die beantragten Rechte der Geräte-Anfrage. */
async function requestScopesOf(...flowArgs: Parameters<typeof twitchAuth.beginDeviceFlow>): Promise<string[]> {
  const request = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(DEVICE_START));
  vi.stubGlobal("fetch", request);
  try {
    await twitchAuth.beginDeviceFlow(...flowArgs);
    expect(request.mock.calls[0]?.[0]).toBe("https://id.twitch.tv/oauth2/device");
    return requestedScopes(request.mock.calls[0]?.[1]?.body as URLSearchParams);
  } finally {
    vi.unstubAllGlobals();
  }
}

function requestedScopes(body: URLSearchParams): string[] {
  const scopes = body.get("scopes");
  if (scopes === null) throw new Error("device request ohne scopes-Parameter");
  return scopes.split(" ");
}

beforeEach(() => {
  settings.clear();
  settings.set("twitch.clientId", "client");
  secrets.clear();
});

describe("twitchAuth Scope-Liste (§11, Audit 07)", () => {
  it("fordert bei der Erstanmeldung nur Chat und die Basis-Ereignisse an", async () => {
    const scopes = await requestScopesOf("client");
    expect([...scopes].sort()).toEqual([...BASE_SCOPES].sort());
    // Keine Verwaltungsmacht über den Kanal in einem frisch ausgestellten Token.
    expect(scopes.filter((scope) => /:manage:|^clips:|:edit:commercial$|:write:/.test(scope))).toEqual([]);
    // Kein Doppel: die Liste kommt als Set, nicht als Verkettung.
    expect(new Set(scopes).size).toBe(scopes.length);
  });

  it("fügt die Rechte der gewählten Funktion hinzu und sonst nichts", async () => {
    const scopes = await requestScopesOf("client", "", undefined, { features: ["raids"] });
    expect([...scopes].sort()).toEqual([...BASE_SCOPES, "channel:manage:raids"].sort());
  });

  it("ergibt mit allen Funktionen genau die frühere Gesamtliste", async () => {
    const scopes = await requestScopesOf("client", "", undefined, { features: OPTIONAL_TWITCH_FEATURES });
    expect([...scopes].sort()).toEqual([...ALL_SCOPES].sort());
    expect(new Set(scopes).size).toBe(scopes.length);
  });

  it("beantragt mit allen Funktionen jedes Recht, das ein Slash-Befehl braucht", async () => {
    const granted = await requestScopesOf("client", "", undefined, { features: OPTIONAL_TWITCH_FEATURES });
    const needed = [...new Set(suggestSlashCommands("/").flatMap((command) => command.scopes))];
    expect(needed.length).toBeGreaterThan(10);
    expect(needed.filter((scope) => !granted.includes(scope))).toEqual([]);
  });

  it("beantragt moderation:read und channel:read:stream nie, Poll-/Prediction-Manage nur mit der Funktion", async () => {
    const all = await requestScopesOf("client", "", undefined, { features: OPTIONAL_TWITCH_FEATURES });
    expect(all).not.toContain("moderation:read");
    expect(all).not.toContain("channel:read:stream");
    expect(all).toContain("channel:manage:polls");
    expect(all).toContain("channel:manage:predictions");
    const base = await requestScopesOf("client");
    expect(base).not.toContain("channel:manage:polls");
    expect(base).not.toContain("channel:manage:predictions");
  });

  it("behält bei einer erneuten Anmeldung die bisher erteilten Rechte desselben Kontos", async () => {
    settings.set("twitch.channelName", "streamer");
    settings.set("twitch.scopes", [...BASE_SCOPES, "moderator:manage:chat_messages", "clips:edit"]);
    const scopes = await requestScopesOf("client", "#Streamer", undefined, { features: ["raids"] });
    expect([...scopes].sort()).toEqual(
      [...BASE_SCOPES, "moderator:manage:chat_messages", "clips:edit", "channel:manage:raids"].sort(),
    );
    // Auch ohne neue Funktion (z. B. Anmeldung nach abgelaufenem Token) fällt nichts weg.
    expect(await requestScopesOf("client")).toContain("clips:edit");
  });

  it("übernimmt nichts von einem anderen Kanal, einer anderen Client-ID oder aus unbekannten Rechten", async () => {
    settings.set("twitch.channelName", "streamer");
    settings.set("twitch.scopes", [...BASE_SCOPES, "clips:edit", "user:read:email"]);
    // Anderer Kanal: kein Recht aus fremder Freigabe.
    expect(await requestScopesOf("client", "anderer")).not.toContain("clips:edit");
    // Andere Client-ID: ebenso.
    expect(await requestScopesOf("fremde-app", "streamer")).not.toContain("clips:edit");
    // Dasselbe Konto: nur Rechte, die die App kennt (user:read:email gehört nicht dazu).
    const own = await requestScopesOf("client", "streamer");
    expect(own).toContain("clips:edit");
    expect(own).not.toContain("user:read:email");
  });

  it("bindet die übernommenen Rechte an die App des Tokens, nicht an das bearbeitbare Client-ID-Feld", async () => {
    settings.set("twitch.channelName", "streamer");
    settings.set("twitch.scopes", [...BASE_SCOPES, "clips:edit"]);
    settings.set("twitch.tokenClientId", "alte-app");
    // Client-ID im Feld geändert und gespeichert, aber noch nicht neu angemeldet: Das Token gehört zur alten App.
    settings.set("twitch.clientId", "neue-app");
    expect(await requestScopesOf("neue-app", "streamer")).not.toContain("clips:edit");
    // Anmeldung bei derselben App wie das Token: Rechte bleiben erhalten.
    expect(await requestScopesOf("alte-app", "streamer")).toContain("clips:edit");
  });

  it("setzt mit baseOnly auf die Basisrechte zurück", async () => {
    settings.set("twitch.channelName", "streamer");
    settings.set("twitch.scopes", [...BASE_SCOPES, "moderator:manage:chat_messages", "clips:edit"]);
    const scopes = await requestScopesOf("client", "streamer", undefined, { baseOnly: true, features: ["raids"] });
    expect([...scopes].sort()).toEqual([...BASE_SCOPES].sort());
  });

  it("deviceFlowScopes liefert keine Doppelten und lässt unbekannte erteilte Rechte weg", () => {
    expect(deviceFlowScopes({ features: ["chat", "raids"] }, ["chat:read", "bits:read", "unbekannt:scope"]).sort()).toEqual(
      [...BASE_SCOPES, "channel:manage:raids"].sort(),
    );
    expect(deviceFlowScopes({ baseOnly: true, features: ["raids"] }, ["clips:edit"]).sort()).toEqual([...BASE_SCOPES].sort());
  });

  it("importManualTokens erkennt clientId und channelName aus oauth2/validate", async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValueOnce(
      Response.json({
        client_id: "gen-client-123",
        login: "TestStreamer",
        user_id: "998877",
        scopes: ["chat:read", "chat:edit"],
      }),
    );
    vi.stubGlobal("fetch", request);
    try {
      const res = await twitchAuth.importManualTokens({
        accessToken: "oauth:abc123token",
        refreshToken: "ref456",
        source: "device",
      });
      expect(res.clientId).toBe("gen-client-123");
      expect(res.channelName).toBe("teststreamer");
      expect(res.channelId).toBe("998877");
      expect(await twitchAuth.getValidAccessToken()).toBe("abc123token");
      expect(settings.get("twitch.clientId")).toBe("gen-client-123");
      expect(settings.get("twitch.channelName")).toBe("teststreamer");
      expect(settings.get("twitch.channelId")).toBe("998877");
      expect(settings.get("twitch.scopes")).toEqual(["chat:read", "chat:edit"]);
      for (const k of settings.keys()) {
        expect(isRegisteredSettingsKey(k)).toBe(true);
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("Token-Refresh je Herkunft (16.11.2026)", () => {
  it("erneuert twitchtokengenerator-Tokens über deren Dienst und speichert das rotierte Refresh-Token", async () => {
    settings.set("twitch.clientId", TOKEN_GENERATOR_CLIENT_ID);
    settings.set("twitch.tokenSource", "twitchtokengenerator");
    secrets.set("twitch.accessToken", "old-access");
    secrets.set("twitch.refreshToken", "ref-1");
    const request = vi.fn<typeof fetch>().mockResolvedValueOnce(
      Response.json({
        success: true,
        access_token: "new-access",
        refresh_token: "ref-2",
        expires_in: 14000,
        client_id: TOKEN_GENERATOR_CLIENT_ID,
        scopes: ["chat:read"],
      }),
    );
    vi.stubGlobal("fetch", request);
    try {
      await expect(twitchAuth.refreshAccessToken()).resolves.toBe("new-access");
      const [url, init] = request.mock.calls[0]!;
      expect(url).toBe("https://twitchtokengenerator.com/api/v2/tokens/refresh");
      expect(init?.method).toBe("POST");
      expect(JSON.parse(String(init?.body))).toEqual({ refresh_token: "ref-1" });
      expect(secrets.get("twitch.accessToken")).toBe("new-access");
      expect(secrets.get("twitch.refreshToken")).toBe("ref-2");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("übernimmt eine abweichende Client-ID aus der Refresh-Antwort", async () => {
    settings.set("twitch.clientId", TOKEN_GENERATOR_CLIENT_ID);
    settings.set("twitch.tokenSource", "twitchtokengenerator");
    secrets.set("twitch.refreshToken", "ref-1");
    vi.stubGlobal("fetch", vi.fn<typeof fetch>().mockResolvedValueOnce(
      Response.json({ success: true, access_token: "new-access", refresh_token: "ref-2", expires_in: 100, client_id: "renamed-generator-app" }),
    ));
    try {
      await twitchAuth.refreshAccessToken();
      expect(settings.get("twitch.clientId")).toBe("renamed-generator-app");
      expect(settings.get("twitch.tokenClientId")).toBe("renamed-generator-app");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("ungültiges Refresh-Token beim Dienst ⇒ TwitchTokenRejected mit Hinweis auf Neuimport", async () => {
    settings.set("twitch.clientId", TOKEN_GENERATOR_CLIENT_ID);
    settings.set("twitch.tokenSource", "twitchtokengenerator");
    secrets.set("twitch.refreshToken", "ref-bad");
    vi.stubGlobal("fetch", vi.fn<typeof fetch>().mockResolvedValueOnce(
      Response.json({ success: false, message: "invalid refresh token or client credentials" }, { status: 400 }),
    ));
    try {
      const err = await twitchAuth.refreshAccessToken().catch((e: unknown) => e);
      expect(err).toBeInstanceOf(TwitchTokenRejected);
      expect(String((err as Error).message)).toMatch(/invalid refresh token.*import a new token/);
      expect(secrets.get("twitch.refreshToken")).toBe("ref-bad");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("Ratenbegrenzung des Dienstes ist vorübergehend, kein Neuimport", async () => {
    settings.set("twitch.clientId", TOKEN_GENERATOR_CLIENT_ID);
    settings.set("twitch.tokenSource", "twitchtokengenerator");
    secrets.set("twitch.refreshToken", "ref-1");
    vi.stubGlobal("fetch", vi.fn<typeof fetch>().mockResolvedValueOnce(
      Response.json({ success: false, message: "rate limit exceeded" }, { status: 429 }),
    ));
    try {
      const err = await twitchAuth.refreshAccessToken().catch((e: unknown) => e);
      expect(err).toBeInstanceOf(Error);
      expect(err).not.toBeInstanceOf(TwitchTokenRejected);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("ohne Herkunftseintrag geht das Refresh-Token nie an den fremden Dienst", async () => {
    secrets.set("twitch.refreshToken", "ref-1");
    const request = vi.fn<typeof fetch>().mockResolvedValueOnce(
      Response.json({ access_token: "new-access", refresh_token: "ref-2" }),
    );
    vi.stubGlobal("fetch", request);
    try {
      await twitchAuth.refreshAccessToken();
      expect(request.mock.calls[0]![0]).toBe("https://id.twitch.tv/oauth2/token");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("validate liefert die Restlaufzeit mit", async () => {
    vi.stubGlobal("fetch", vi.fn<typeof fetch>().mockResolvedValueOnce(
      Response.json({ client_id: "client", login: "streamer", user_id: "1", scopes: [], expires_in: 5400 }),
    ));
    try {
      const v = await twitchAuth.validateAccessToken("acc", "client");
      expect(v.expiresInSec).toBe(5400);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("Refresh-Token nur an den Aussteller (Audit H3)", () => {
  /** HTTP-Mock: beantwortet validate, Profil und beide Refresh-Wege; merkt jeden Aufruf. */
  function stubTwitch(clientId: string) {
    const request = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/oauth2/validate")) {
        return Response.json({ client_id: clientId, login: "streamer", user_id: "1", scopes: [], expires_in: 100 });
      }
      return Response.json({ success: true, access_token: "new-access", refresh_token: "ref-2", client_id: clientId });
    });
    vi.stubGlobal("fetch", request);
    return request;
  }

  /** Alles, was an den Generator-Dienst ging: Ziel und Body. */
  function sentToGenerator(request: ReturnType<typeof stubTwitch>): string[] {
    return request.mock.calls
      .filter(([url]) => String(url).includes("twitchtokengenerator"))
      .map(([url, init]) => `${String(url)} ${String(init?.body)}`);
  }

  afterEach(() => vi.unstubAllGlobals());

  it("eigene Twitch-App: erneuert wird direkt bei Twitch, nie beim Generator", async () => {
    const request = stubTwitch("own-client");
    await twitchAuth.importManualTokens({ accessToken: "acc", refreshToken: "own-ref", source: "device" });
    expect(settings.get("twitch.tokenSource")).toBe("device");
    expect(settings.get("twitch.tokenClientId")).toBe("own-client");

    await twitchAuth.refreshAccessToken();
    expect(request.mock.calls.at(-1)![0]).toBe(TWITCH_REFRESH_URL);
    expect(sentToGenerator(request)).toEqual([]);
  });

  it("lehnt die Generator-Wahl für eine andere Client-ID ab und speichert nichts", async () => {
    const request = stubTwitch("own-client");
    await expect(
      twitchAuth.importManualTokens({ accessToken: "acc", refreshToken: "own-ref", source: "twitchtokengenerator" }),
    ).rejects.toBeInstanceOf(TwitchTokenOriginError);
    expect(secrets.size).toBe(0);
    expect(settings.has("twitch.tokenSource")).toBe(false);
    expect(sentToGenerator(request)).toEqual([]);
  });

  it("die echte Abweisung wird in der App-Sprache erklärt, nicht als englischer Rohtext", async () => {
    stubTwitch("own-client");
    const error = await twitchAuth
      .importManualTokens({ accessToken: "acc", source: "twitchtokengenerator" })
      .catch((err: unknown) => err);
    expect(tokenImportError(error, (key) => key)).toBe("settings.accounts.manual.originMismatch");
  });

  it("der ausdrücklich gewählte Generator-Pfad funktioniert weiterhin", async () => {
    const request = stubTwitch(TOKEN_GENERATOR_CLIENT_ID);
    await twitchAuth.importManualTokens({ accessToken: "acc", refreshToken: "ref-1", source: "twitchtokengenerator" });
    expect(await twitchAuth.tokenSource()).toBe("twitchtokengenerator");
    expect(settings.get("twitch.tokenClientId")).toBe(TOKEN_GENERATOR_CLIENT_ID);

    await expect(twitchAuth.refreshAccessToken()).resolves.toBe("new-access");
    expect(sentToGenerator(request)).toEqual([`${GENERATOR_REFRESH_URL} {"refresh_token":"ref-1"}`]);
    expect(secrets.get("twitch.refreshToken")).toBe("ref-2");
  });

  it("Generator-Token, aber nicht gewählt: der Dienst bekommt nichts", async () => {
    const request = stubTwitch(TOKEN_GENERATOR_CLIENT_ID);
    await twitchAuth.importManualTokens({ accessToken: "acc", refreshToken: "ref-1", source: "device" });
    await twitchAuth.refreshAccessToken();
    expect(sentToGenerator(request)).toEqual([]);
  });

  it("Altbestand mit eigener Client-ID verlangt eine neue Zuordnung statt zu senden", async () => {
    // Vor der Korrektur bekam JEDER manuelle Import die Herkunft "twitchtokengenerator".
    settings.set("twitch.clientId", "own-client");
    settings.set("twitch.tokenSource", "twitchtokengenerator");
    secrets.set("twitch.refreshToken", "own-ref");
    const request = stubTwitch("own-client");
    await expect(twitchAuth.refreshAccessToken()).rejects.toBeInstanceOf(TwitchTokenRejected);
    expect(request).not.toHaveBeenCalled();
    expect(secrets.get("twitch.refreshToken")).toBe("own-ref");
  });

  it("Altbestand ohne gespeicherte Client-ID sendet nichts", async () => {
    settings.delete("twitch.clientId");
    settings.set("twitch.tokenSource", "twitchtokengenerator");
    secrets.set("twitch.refreshToken", "ref-1");
    const request = stubTwitch("own-client");
    await expect(twitchAuth.refreshAccessToken()).rejects.toThrow();
    expect(request).not.toHaveBeenCalled();
  });

  it("Altbestand mit der Generator-Client-ID läuft weiter und wird dabei gebunden", async () => {
    settings.set("twitch.clientId", TOKEN_GENERATOR_CLIENT_ID);
    settings.set("twitch.tokenSource", "twitchtokengenerator");
    secrets.set("twitch.refreshToken", "ref-1");
    const request = stubTwitch(TOKEN_GENERATOR_CLIENT_ID);
    await expect(twitchAuth.refreshAccessToken()).resolves.toBe("new-access");
    expect(sentToGenerator(request)).toHaveLength(1);
    expect(settings.get("twitch.tokenClientId")).toBe(TOKEN_GENERATOR_CLIENT_ID);
  });

  it("ein später geändertes Client-ID-Feld ändert den Empfänger gespeicherter Tokens nicht", async () => {
    settings.set("twitch.clientId", TOKEN_GENERATOR_CLIENT_ID);
    settings.set("twitch.tokenClientId", "own-client");
    settings.set("twitch.tokenSource", "twitchtokengenerator");
    secrets.set("twitch.refreshToken", "own-ref");
    const request = stubTwitch("own-client");
    await expect(twitchAuth.refreshAccessToken()).rejects.toBeInstanceOf(TwitchTokenRejected);
    expect(request).not.toHaveBeenCalled();
  });

  it("neue Einstellungen sind registriert", async () => {
    stubTwitch("own-client");
    await twitchAuth.importManualTokens({ accessToken: "acc", refreshToken: "ref", source: "device" });
    for (const key of settings.keys()) expect(isRegisteredSettingsKey(key), key).toBe(true);
  });
});
