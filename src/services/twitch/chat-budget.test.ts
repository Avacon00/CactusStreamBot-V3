/**
 * Gemeinsames Sendebudget unmittelbar vor dem IRC-Versand (Audit M13): Alle automatischen Antworten teilen es sich,
 * Nachrichten von Hand gehen immer raus und zählen mit.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { NormalizedChatMessage } from "@cactus/contracts";
import { twitchChat } from "./chat";

class FakeSocket {
  static last: FakeSocket;
  static OPEN = 1;
  readyState = 0;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;
  constructor(readonly url: string) {
    FakeSocket.last = this;
  }
  send(line: string): void {
    this.sent.push(line);
  }
  close(): void {
    this.readyState = 3;
  }
  open(): void {
    this.readyState = 1;
    this.onopen?.();
  }
  receive(...lines: string[]): void {
    this.onmessage?.({ data: lines.join("\r\n") });
  }
}

let clock = 1_700_000_000_000;
let messages: NormalizedChatMessage[] = [];
let unsubscribe: () => void = () => undefined;

function connect(login = "kaktusbot"): FakeSocket {
  twitchChat.start({ accessToken: "tok", login, channelName: "kaktusstreamer" });
  FakeSocket.last.open();
  return FakeSocket.last;
}

/** Schickt `count` verschiedene automatische Nachrichten und liefert, wie viele davon rausgingen. */
function sendMany(count: number, prefix = "antwort"): number {
  let passed = 0;
  for (let i = 0; i < count; i += 1) {
    try {
      twitchChat.send(`${prefix} ${i}`);
      passed += 1;
    } catch (err) {
      expect(String(err)).toMatch(/send limit/);
    }
  }
  return passed;
}

const privmsgs = (socket: FakeSocket) => socket.sent.filter((line) => line.startsWith("PRIVMSG "));

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime((clock += 3_600_000));
  messages = [];
  vi.stubGlobal("WebSocket", FakeSocket);
  unsubscribe = twitchChat.onMessage((msg) => messages.push(msg));
});

afterEach(() => {
  unsubscribe();
  twitchChat.stop();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("ein normales Konto sendet höchstens 15 automatische Nachrichten je 30 Sekunden", () => {
  const socket = connect();
  expect(sendMany(40)).toBe(15);
  expect(privmsgs(socket)).toHaveLength(15);
  vi.advanceTimersByTime(29_000);
  expect(sendMany(1, "zu früh")).toBe(0);
  vi.advanceTimersByTime(1_000);
  expect(sendMany(40, "neu")).toBe(15);
});

it("ein Neuverbinden desselben Kontos leert das Budget nicht", () => {
  connect();
  sendMany(15);
  twitchChat.stop();
  connect();
  expect(sendMany(1, "nach neustart")).toBe(0);
});

it.each([
  ["der Broadcaster selbst", "kaktusstreamer", ""],
  ["ein Moderator", "kaktusmod", "@badges=moderator/1;mod=1 :tmi.twitch.tv USERSTATE #kaktusstreamer"],
])("%s darf mehr, aber auch nur begrenzt", (_label, login, userstate) => {
  const socket = connect(login);
  if (userstate !== "") socket.receive(userstate);
  expect(sendMany(100)).toBe(75);
});

it("Nachrichten von Hand gehen immer raus und zählen zum gemeinsamen Limit", () => {
  const socket = connect();
  for (let i = 0; i < 30; i += 1) twitchChat.send(`hand ${i}`, { manual: true });
  expect(privmsgs(socket)).toHaveLength(30);
  expect(sendMany(1)).toBe(0);
});

it("dieselbe Art von Hinweis geht höchstens einmal je 10 Sekunden raus", () => {
  const socket = connect();
  twitchChat.send("@a Keine Herausforderung offen.", { repeatKey: "duel-none" });
  expect(() => twitchChat.send("@b Keine Herausforderung offen.", { repeatKey: "duel-none" })).toThrow(/moments ago/);
  twitchChat.send("@b So geht's", { repeatKey: "duel-usage" });
  twitchChat.send("ohne Kennung");
  twitchChat.send("ohne Kennung");
  expect(privmsgs(socket)).toHaveLength(4);
  vi.advanceTimersByTime(10_000);
  twitchChat.send("@c Keine Herausforderung offen.", { repeatKey: "duel-none" });
  expect(privmsgs(socket)).toHaveLength(5);
});

it("meldet ein erschöpftes Limit einmal je Fenster im Feed, nicht bei jedem Versuch", () => {
  connect();
  sendMany(40);
  const notices = () => messages.filter((msg) => msg.isSystem);
  expect(notices()).toHaveLength(1);
  expect(notices()[0]?.text).toContain("Sendelimit");
  vi.advanceTimersByTime(30_000);
  sendMany(40, "neu");
  expect(notices()).toHaveLength(2);
});
