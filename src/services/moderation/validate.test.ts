/**
 * Regel-Validierung (§12/§06): defekte Regeln müssen beim LESEN als sichtbarer
 * Fehler auffallen. Der Regressionstest unten pins den Befund vom 11.11.:
 * `params: {}` bestand die alte Prüfung (nur „ist ein Objekt"), die
 * core-Auswertung warf dann aber einen TypeError mitten in der Chat-Pipeline —
 * Befehle, TTS, !sr und Community fielen für jede Zuschauernachricht aus.
 */

import { describe, expect, it } from "vitest";
import type { ModerationContext } from "@cactus/contracts";
import { evaluateMessage } from "@cactus/core";
import { validateModRules } from "@/services/moderation";

const CTX: ModerationContext = {
  messageId: "m1",
  userId: "u1",
  displayName: "viewer",
  roles: [],
  channelId: "c1",
  provider: "twitch",
  text: "HALLO HALLO http://example.com welt",
};

const CAPS = {
  id: "caps",
  kind: "caps",
  enabled: true,
  action: "delete",
  params: { maxCapsPercent: 80, maxConsecutiveCaps: 10, minTextLength: 12 },
};
const LINKS = {
  id: "links",
  kind: "links",
  enabled: true,
  action: "timeout",
  timeoutSeconds: 60,
  params: { allowList: ["example.org"], blockList: ["spam.test"], blockAllLinks: false },
};
const BLACKLIST = {
  id: "blacklist",
  kind: "blacklist",
  enabled: true,
  action: "ban",
  params: { terms: ["spam"] },
};
const WHITELIST = {
  id: "whitelist",
  kind: "whitelist",
  enabled: false,
  action: "delete",
  params: { terms: ["erlaubt"] },
};

describe("validateModRules (§12)", () => {
  it("akzeptiert wohlgeformte Regeln aller vier Arten und normalisiert sie", () => {
    const rules = validateModRules([CAPS, LINKS, BLACKLIST, WHITELIST]);
    expect(rules).toHaveLength(4);
    expect(rules[0]?.params).toEqual(CAPS.params);
    expect(rules[1]?.params).toEqual(LINKS.params);
    expect(rules[1]?.timeoutSeconds).toBe(60);
    expect(rules[3]?.enabled).toBe(false);
  });

  it("lehnt params ab, deren Felder fehlen", () => {
    for (const kind of ["caps", "links", "blacklist", "whitelist"] as const) {
      const broken = { id: "r1", kind, enabled: true, action: "delete", params: {} };
      expect(() => validateModRules([broken]), kind).toThrow(/\.params\./);
    }
  });

  it("lehnt params ab, deren Felder den falschen Typ haben", () => {
    expect(() =>
      validateModRules([{ ...BLACKLIST, params: { terms: "spam" } }]),
    ).toThrow(/params\.terms/);
    expect(() =>
      validateModRules([{ ...BLACKLIST, params: { terms: ["ok", 7] } }]),
    ).toThrow(/params\.terms/);
    expect(() =>
      validateModRules([{ ...CAPS, params: { ...CAPS.params, maxCapsPercent: "80" } }]),
    ).toThrow(/params\.maxCapsPercent/);
    expect(() =>
      validateModRules([{ ...CAPS, params: { ...CAPS.params, minTextLength: Number.NaN } }]),
    ).toThrow(/params\.minTextLength/);
    expect(() =>
      validateModRules([{ ...LINKS, params: { ...LINKS.params, allowList: "example.org" } }]),
    ).toThrow(/params\.allowList/);
    expect(() =>
      validateModRules([{ ...LINKS, params: { ...LINKS.params, blockAllLinks: "yes" } }]),
    ).toThrow(/params\.blockAllLinks/);
  });

  it("meldet den Index der defekten Regel und behält die übrigen Fehlerklassen bei", () => {
    expect(() => validateModRules([CAPS, { ...BLACKLIST, params: {} }])).toThrow(
      /moderation\.rules\[1\]\.params\.terms/,
    );
    expect(() => validateModRules("keine liste")).toThrow(/does not hold a rule list/);
    expect(() => validateModRules([{ ...BLACKLIST, kind: "unknown" }])).toThrow(/unknown rule kind/);
    expect(() => validateModRules([{ ...BLACKLIST, action: "kick" }])).toThrow(/unknown action/);
    expect(() => validateModRules([{ ...BLACKLIST, id: "" }])).toThrow(/missing rule id/);
    expect(() => validateModRules([{ ...BLACKLIST, params: null }])).toThrow(/missing params/);
  });

  it("jede AKZEPTIERTE Regel ist ohne TypeError auswertbar (Vertrag validate ↔ evaluate)", () => {
    const rules = validateModRules([CAPS, LINKS, BLACKLIST, WHITELIST]);
    expect(() => evaluateMessage(rules, CTX)).not.toThrow();

    // Blacklist ("spam") und Links-Blocklist ("spam.test") müssen greifen;
    // die deaktivierte Whitelist bleibt stumm.
    const violations = evaluateMessage(rules, {
      ...CTX,
      text: "kauft spam hier http://spam.test",
    });
    expect(violations.map((v) => v.kind).sort()).toEqual(["blacklist", "links"]);
    expect(violations.every((v) => v.kind !== "whitelist")).toBe(true);
  });
});
