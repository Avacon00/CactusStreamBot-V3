import { describe, expect, it } from "vitest";
import { validateKofiOverlayUrl } from "@/services/kofi";

describe("validateKofiOverlayUrl (§10/§16)", () => {
  it("leer bedeutet 'nicht gesetzt' und bleibt erlaubt", () => {
    expect(validateKofiOverlayUrl("")).toBeNull();
    expect(validateKofiOverlayUrl("   ")).toBeNull();
  });

  it("akzeptiert https mit freiem Host (Ko-fi-CDNs)", () => {
    expect(validateKofiOverlayUrl("https://ko-fi.com/overlay/abc")).toBeNull();
    expect(validateKofiOverlayUrl("https://cdn.example.org/widget?id=1")).toBeNull();
  });

  it("lehnt ab: http, unparsebar, eingebettete Credentials", () => {
    expect(validateKofiOverlayUrl("http://ko-fi.com/x")).toMatch(/protocol/);
    expect(validateKofiOverlayUrl("::nope::")).toMatch(/not a valid URL/);
    expect(validateKofiOverlayUrl("https://user:pw@ko-fi.com/x")).toMatch(/credentials/);
  });

  it("Meldungen enthalten nie URL oder Secret (§10)", () => {
    const bad = "https://user:SUPERTOKEN@ko-fi.com/overlay";
    const msg = validateKofiOverlayUrl(bad);
    expect(msg).not.toBeNull();
    expect(msg).not.toContain("SUPERTOKEN");
    expect(msg).not.toContain(bad);
  });
});
