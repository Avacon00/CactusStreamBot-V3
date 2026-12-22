/**
 * twitchChat — Host und eigene Nachrichten (Generalprobe 16.11.2026).
 * - Der Chat muss den WebSocket-Host irc-ws.chat.twitch.tv nutzen
 *   (irc.chat.twitch.tv antwortet auf den WebSocket-Handshake mit 404).
 * - Twitch echot dem sendenden Socket nichts: eigene Nachrichten werden lokal
 *   eingeblendet, mit Identität aus USERSTATE, und lösen keine Befehle aus.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isCommandEligible, type NormalizedChatMessage } from "@cactus/contracts";
import { twitchChat } from "./chat";

class FakeSocket {
  static instances: FakeSocket[] = [];
  static OPEN = 1;
  readyState = 0;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;
  constructor(readonly url: string) {
    FakeSocket.instances.push(this);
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

let messages: NormalizedChatMessage[] = [];
let unsubscribe: () => void = () => undefined;

beforeEach(() => {
  FakeSocket.instances = [];
  messages = [];
  vi.stubGlobal("WebSocket", FakeSocket);
  unsubscribe = twitchChat.onMessage((msg) => messages.push(msg));
  twitchChat.start({ accessToken: "tok", login: "kaktusstreamer", channelName: "kaktusstreamer" });
});

afterEach(() => {
  unsubscribe();
  twitchChat.stop();
  vi.unstubAllGlobals();
});

describe("twitchChat", () => {
  it("verbindet sich mit dem WebSocket-Host irc-ws.chat.twitch.tv", () => {
    expect(FakeSocket.instances[0]?.url).toBe("wss://irc-ws.chat.twitch.tv:443");
  });

  it("wechselt bei RECONNECT sofort und tritt genau einmal erneut bei", async () => {
    vi.useFakeTimers();
    try {
      const old = FakeSocket.instances[0]!;
      old.open();
      const lateClose = old.onclose;
      old.receive(":tmi.twitch.tv RECONNECT", ":tmi.twitch.tv RECONNECT");
      expect(old.readyState).toBe(3);
      const next = FakeSocket.instances[1]!;
      next.open();
      expect(next.sent).toContain("JOIN #kaktusstreamer");
      lateClose?.({ code: 1000 });
      await vi.advanceTimersByTimeAsync(5000);
      expect(FakeSocket.instances).toHaveLength(2);
      next.close();
      next.onclose?.({ code: 1000 });
      expect(() => twitchChat.send("test")).toThrow();
      await vi.advanceTimersByTimeAsync(1100);
      expect(FakeSocket.instances).toHaveLength(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("blendet eigene gesendete Nachrichten mit Namen, Farbe und Badges ein", () => {
    const ws = FakeSocket.instances[0]!;
    ws.open();
    ws.receive(
      ":tmi.twitch.tv 001 kaktusstreamer :Welcome",
      "@badges=broadcaster/1;color=#1E90FF;display-name=KaktusStreamer;user-id=4242 :tmi.twitch.tv GLOBALUSERSTATE",
      "@badges=broadcaster/1;color=#1E90FF;display-name=KaktusStreamer;mod=0 :tmi.twitch.tv USERSTATE #kaktusstreamer",
    );
    twitchChat.send("Hallo Chat!");

    expect(ws.sent.at(-1)).toBe("PRIVMSG #kaktusstreamer :Hallo Chat!");
    expect(messages).toHaveLength(1);
    const echo = messages[0]!;
    expect(echo).toMatchObject({
      provider: "twitch",
      text: "Hallo Chat!",
      displayName: "KaktusStreamer",
      color: "#1E90FF",
      userId: "4242",
      isOwnEcho: true,
    });
    expect(echo.roles).toContain("broadcaster");
    // Lokale Ersatz-ID: keine Helix-Aktion (Löschen) auf eine Fantasie-ID.
    expect(echo.messageId.startsWith("local-")).toBe(true);
  });

  it("ohne USERSTATE erscheint die Nachricht trotzdem, mit dem Login als Namen", () => {
    const ws = FakeSocket.instances[0]!;
    ws.open();
    twitchChat.send("erste Nachricht");
    expect(messages[0]).toMatchObject({ displayName: "kaktusstreamer", text: "erste Nachricht", isOwnEcho: true });
  });

  it("zeigt eine eigene /me-Zeile wie bei anderen ohne das Befehlswort", () => {
    const ws = FakeSocket.instances[0]!;
    ws.open();
    twitchChat.send("/me winkt");
    expect(ws.sent).toContain("PRIVMSG #kaktusstreamer :/me winkt");
    expect(messages[0]).toMatchObject({ text: "winkt", isOwnEcho: true });
  });

  it("eigene Nachrichten lösen nie Befehle aus (kein Selbstgespräch des Bots)", () => {
    const ws = FakeSocket.instances[0]!;
    ws.open();
    twitchChat.send("!so jemand");
    expect(isCommandEligible(messages[0]!)).toBe(false);
    expect(messages[0]!.isOwnInput).toBeUndefined();
  });

  it("markiert im App-Chatfeld getippte Zeilen als eigene Eingabe (Befehle dürfen auslösen)", () => {
    const ws = FakeSocket.instances[0]!;
    ws.open();
    twitchChat.send("!coinflip", { manual: true });
    expect(messages[0]).toMatchObject({ text: "!coinflip", isOwnEcho: true, isOwnInput: true });
    // Loyalität, TTS und Moderation bleiben außen vor: der allgemeine Chat-Pfad gilt weiter nicht.
    expect(isCommandEligible(messages[0]!)).toBe(false);
  });

  it("Nachrichten anderer kommen weiter normal an und bleiben befehlsfähig", () => {
    const ws = FakeSocket.instances[0]!;
    ws.open();
    ws.receive("@id=abc;display-name=Zuschauer;user-id=1 :zuschauer!zuschauer@zuschauer.tmi.twitch.tv PRIVMSG #kaktusstreamer :test");
    expect(messages[0]).toMatchObject({ text: "test", displayName: "Zuschauer" });
    expect(messages[0]!.isOwnEcho).toBeUndefined();
    expect(isCommandEligible(messages[0]!)).toBe(true);
  });
});
