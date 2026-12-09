import { describe, expect, it, vi } from "vitest";

const invokeMock = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock, isTauri: () => true }));

import { installGlobalErrorHandlers, reportClientError, sanitizeForLog } from "./client-errors";

describe("sanitizeForLog", () => {
  it("schwärzt Tokens und lange Schlüssel", () => {
    expect(sanitizeForLog("GET /overlay/alerts?token=abc123&x=1")).toBe("GET /overlay/alerts?token=[entfernt]&x=1");
    expect(sanitizeForLog("Authorization: Bearer abcDEF123.xyz")).toContain("Bearer [entfernt]");
    expect(sanitizeForLog(`key ${"a".repeat(40)} end`)).toBe("key [entfernt] end");
  });

  it("kürzt sehr lange Meldungen", () => {
    expect(sanitizeForLog("x ".repeat(2000)).length).toBeLessThanOrEqual(1500);
  });
});

describe("reportClientError", () => {
  it("schreibt ins Protokoll und begrenzt Fehlerschleifen", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    invokeMock.mockClear();
    const start = 10_000_000;
    for (let i = 0; i < 50; i += 1) reportClientError("test", new Error("boom"), start);
    expect(invokeMock).toHaveBeenCalledTimes(20);
    expect(invokeMock.mock.calls[0]).toEqual(["plugin:log|log", expect.objectContaining({ level: 5 })]);
    reportClientError("test", new Error("später"), start + 61_000);
    expect(invokeMock).toHaveBeenCalledTimes(21);
  });
});

describe("installGlobalErrorHandlers", () => {
  it("meldet window-Fehler und unhandled rejections", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    invokeMock.mockClear();
    const target = new EventTarget() as unknown as Window;
    installGlobalErrorHandlers(target);
    const rejection = Object.assign(new Event("unhandledrejection"), { reason: new Error("nope") });
    (target as unknown as EventTarget).dispatchEvent(rejection);
    expect(console.error).toHaveBeenCalled();
  });
});
