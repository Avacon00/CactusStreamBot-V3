import { afterEach, expect, it, vi } from "vitest";

const { settings } = vi.hoisted(() => ({ settings: { "discord.webhookEnabled": true, "discord.events": ["song-request", "action"] } }));
vi.mock("@/services/database", () => ({ settingsRepo: { getAll: async () => settings } }));
vi.mock("@/services/security", () => ({ securityService: { decryptSecret: async () => "https://discord.com/api/webhooks/123/test-token" } }));

import { discordService } from "./index";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it("löst mit Zuschauertext keine Erwähnungen aus (Audit N2)", async () => {
  const request = vi.fn<typeof fetch>().mockImplementation(async () => new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", request);
  const title = "@everyone @here <@123456789> <@&987654321> neuer Song";

  await expect(discordService.notify("song-request", title)).resolves.toBe(true);
  await expect(discordService.notify("action", title)).resolves.toBe(true);
  await discordService.sendTest();

  const bodies = request.mock.calls.map(([, init]) => JSON.parse(String(init?.body)) as Record<string, unknown>);
  expect(bodies).toHaveLength(3);
  for (const body of bodies) expect(body.allowed_mentions).toEqual({ parse: [] });
  // Der Text selbst bleibt unverändert: Discord zeigt ihn an, benachrichtigt aber niemanden.
  // Ohne internes Kürzel: Was hier steht, liest die ganze Community (Live-Probe 08.12.2026).
  expect(bodies[0]?.content).toBe(title);
});

it("der Discord-Test liest Webhook-Metadaten per GET und folgt keinen Weiterleitungen", async () => {
  const request = vi.fn<typeof fetch>();
  request.mockResolvedValueOnce(Response.json({ id: "123" }));
  vi.stubGlobal("fetch", request);
  const signal = new AbortController().signal;
  const url = "https://discord.com/api/webhooks/123/test-token";
  await expect(discordService.checkWebhook(url + "?wait=true", signal)).resolves.toBe(true);
  expect(request).toHaveBeenCalledExactlyOnceWith(new URL(url), { method: "GET", redirect: "error", signal });

  request.mockResolvedValueOnce(new Response(null, { status: 404 }));
  await expect(discordService.checkWebhook(url, signal)).resolves.toBe(false);
  await expect(discordService.checkWebhook("https://discord.com/api/webhooks/123", signal)).resolves.toBe(false);
  expect(request).toHaveBeenCalledTimes(2);
});

it("der Webhook-POST hat ein Zeitlimit und folgt keinen Weiterleitungen", async () => {
  const request = vi.fn<typeof fetch>().mockImplementation(async () => new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", request);

  await discordService.sendTest();

  const init = request.mock.calls[0]?.[1];
  expect(init?.signal).toBeInstanceOf(AbortSignal);
  expect(init?.redirect).toBe("error");
});

it("ein hängender Webhook-POST bricht nach 10 s mit einer Meldung ohne URL ab", async () => {
  vi.useFakeTimers();
  // AbortSignal.timeout nutzt interne Zeitgeber, die Fake-Timer nicht erreichen: durch einen steuerbaren ersetzen.
  const wait = vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(new DOMException("The operation timed out.", "TimeoutError")), ms);
    return controller.signal;
  });
  vi.stubGlobal("fetch", vi.fn((_url: unknown, init?: RequestInit) =>
    new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
    })));

  const outcome = discordService.sendTest().then(() => null, (error: Error) => error);
  await vi.advanceTimersByTimeAsync(10_000);

  const error = await outcome;
  expect(wait).toHaveBeenCalledWith(10_000);
  expect(error?.message).toBe("Discord webhook timed out after 10 s");
  expect(error?.message).not.toContain("discord.com");
  expect(error?.message).not.toContain("test-token");
});

