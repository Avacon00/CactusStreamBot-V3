import { afterEach, expect, it, vi } from "vitest";
import { useConnectionStore } from "@/stores/useConnectionStore";
import { obsClient } from "./client";

vi.mock("@/services/security", () => ({ securityService: { decryptSecret: vi.fn(async () => null) } }));

class TestSocket {
  static OPEN = 1;
  static all: TestSocket[] = [];
  readonly readyState = TestSocket.OPEN;
  onmessage: ((message: { data: string }) => void) | null = null;
  close = vi.fn();
  send = vi.fn();
  constructor(readonly url: string) { TestSocket.all.push(this); }
}

afterEach(async () => {
  await obsClient.disconnect();
  TestSocket.all = [];
  vi.unstubAllGlobals();
});

it("ein ersetzter OBS-Handshake schließt seinen Socket und behält den neueren Zustand", async () => {
  vi.stubGlobal("WebSocket", TestSocket);
  const oldConnection = obsClient.connect("127.0.0.1", 4455);
  const oldFailure = expect(oldConnection).rejects.toThrow("cancelled");
  await vi.waitFor(() => expect(TestSocket.all).toHaveLength(1));
  const old = TestSocket.all[0]!;
  const late = old.onmessage;

  const newConnection = obsClient.connect("127.0.0.1", 4456);
  await vi.waitFor(() => expect(TestSocket.all).toHaveLength(2));
  const latest = TestSocket.all[1]!;
  const identified = { data: JSON.stringify({ op: 2, d: { negotiatedRpcVersion: 1 } }) };
  latest.onmessage?.(identified);
  await newConnection;
  late?.(identified);
  await oldFailure;

  expect(old.close).toHaveBeenCalledTimes(1);
  expect(latest.close).not.toHaveBeenCalled();
  expect(useConnectionStore.getState().obs).toMatchObject({ state: "connected", detail: "127.0.0.1:4456" });
  const version = obsClient.request("GetVersion");
  expect(old.send).not.toHaveBeenCalled();
  expect(latest.send).toHaveBeenCalledWith(expect.stringContaining("GetVersion"));
  latest.onmessage?.({ data: JSON.stringify({ op: 7, d: {
    requestId: "cactus-1", requestStatus: { result: true }, responseData: { obsVersion: "32" },
  } }) });
  await expect(version).resolves.toEqual({ obsVersion: "32" });
});

it("der OBS-Test schließt nur den Prüf-Socket und lässt die laufende Verbindung bestehen", async () => {
  vi.stubGlobal("WebSocket", TestSocket);
  const identified = { data: JSON.stringify({ op: 2, d: { negotiatedRpcVersion: 1 } }) };
  const connection = obsClient.connect("127.0.0.1", 4455);
  await vi.waitFor(() => expect(TestSocket.all).toHaveLength(1));
  const active = TestSocket.all[0]!;
  active.onmessage?.(identified);
  await connection;

  const check = obsClient.testConnection("127.0.0.1", 4456, "", new AbortController().signal);
  await vi.waitFor(() => expect(TestSocket.all).toHaveLength(2));
  const probe = TestSocket.all[1]!;
  expect(probe.url).toBe("ws://127.0.0.1:4456/");
  probe.onmessage?.(identified);
  await check;
  expect(probe.close).toHaveBeenCalledTimes(1);
  expect(active.close).not.toHaveBeenCalled();
  expect(useConnectionStore.getState().obs).toMatchObject({ state: "connected", detail: "127.0.0.1:4455" });
});

it.each([["example.org", 4455], ["127.0.0.1@other", 4455], ["localhost", 0], ["localhost", 65536], ["localhost", 1.5]] as const)(
  "rejects invalid OBS target %s:%s before creating a socket", async (host, port) => {
    vi.stubGlobal("WebSocket", TestSocket);
    await expect(obsClient.connect(host, port)).rejects.toThrow("invalid OBS");
    await expect(obsClient.testConnection(host, port, "", new AbortController().signal)).rejects.toThrow("invalid OBS");
    expect(TestSocket.all).toHaveLength(0);
  },
);
