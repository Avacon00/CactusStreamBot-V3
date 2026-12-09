import { describe, expect, it } from "vitest";
import { pageTintFor, SETTINGS_TINTS } from "./page-tint";

describe("pageTintFor", () => {
  it("ordnet Seiten ihren Tint zu", () => {
    expect(pageTintFor("/commands")).toBe("gelb");
    expect(pageTintFor("/moderation")).toBe("rosa");
    expect(pageTintFor("/community")).toBe("blau");
    expect(pageTintFor("/soundboard")).toBe("mint");
  });

  it("Einstellungen haben keine Seitenfarbe, ihre Abschnitte tragen je einen eigenen Tint", () => {
    expect(pageTintFor("/settings")).toBeNull();
    expect(pageTintFor("/settings/obs")).toBeNull();
    expect(SETTINGS_TINTS.obs).toBe("mint");
    expect(SETTINGS_TINTS.security).toBe("grau");
    expect(SETTINGS_TINTS.localControl).toBe("blau");
  });

  it("Dashboard, Overlays und Unbekanntes bekommen keine Seitenfarbe", () => {
    expect(pageTintFor("/")).toBeNull();
    expect(pageTintFor("/overlays")).toBeNull();
    expect(pageTintFor("/irgendwas")).toBeNull();
  });
});
