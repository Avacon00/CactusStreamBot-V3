import { describe, expect, it } from "vitest";
import { filterTtsText } from "./tts-filter";

describe("filterTtsText (§13: Links/gesperrte Inhalte filtern, Limits beachten)", () => {
  it("Default-Limit ist 200 Zeichen (TTS_DEFAULTS)", () => {
    const ok = filterTtsText("a".repeat(200));
    expect(ok.ok).toBe(true);
    const tooLong = filterTtsText("a".repeat(201));
    expect(tooLong.ok).toBe(false);
    if (!tooLong.ok) expect(tooLong.reason).toBe("too-long");
  });

  it("über dem Limit wird ABGELEHNT, nicht still gekappt", () => {
    const r = filterTtsText("x".repeat(500), { maxChars: 100 });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe("too-long");
  });

  it("URLs werden entfernt (http, https, www.)", () => {
    const r = filterTtsText("schau https://evil.example.com/a und www.example.de jetzt");
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.text).not.toContain("https://");
      expect(r.text).not.toContain("www.");
      expect(r.text).toContain("schau");
      expect(r.text).toContain("jetzt");
    }
  });

  it("blockUrls=false lässt Links stehen", () => {
    const r = filterTtsText("https://example.com", { blockUrls: false });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.text).toContain("https://example.com");
  });

  it("nur Link → nach Filter leer → empty", () => {
    const r = filterTtsText("https://example.com");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe("empty");
  });

  it("leerer Input → empty", () => {
    const r = filterTtsText("   ");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe("empty");
  });

  it("blockierte Begriffe werden entfernt", () => {
    const r = filterTtsText("hallo spamwort welt", { blockedTerms: ["spamwort"] });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.text).toBe("hallo welt");
  });

  it("Steuerzeichen werden entfernt", () => {
    const withNull = "hallo" + String.fromCharCode(0) + "welt";
    const r = filterTtsText(withNull);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.text).not.toContain(String.fromCharCode(0));
      expect(r.text).toContain("hallo");
      expect(r.text).toContain("welt");
    }
  });

  it("mehrfache Leerzeichen nach Filterung werden zusammengefasst", () => {
    const r = filterTtsText("a https://x.example    b");
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.text).toBe("a b");
  });
});
