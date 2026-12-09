import { describe, expect, it } from "vitest";
import { updateErrorKind } from "./index";

describe("updateErrorKind", () => {
  it("liest die Fehlerart aus der Rust-Meldung", () => {
    expect(updateErrorKind(new Error("update-no-release: could not fetch a valid release JSON"))).toBe("no-release");
    expect(updateErrorKind(new Error("update-network: timeout"))).toBe("network");
    expect(updateErrorKind(new Error("update-signature: invalid signature"))).toBe("signature");
    expect(updateErrorKind(new Error("update-not-configured: no updater key"))).toBe("not-configured");
    expect(updateErrorKind(new Error("update-not-installable: x"))).toBe("not-installable");
    expect(updateErrorKind(new Error("update-none-pending: check first"))).toBe("none-pending");
  });

  it("unbekannte Fehler sind other, auch Nicht-Error-Werte", () => {
    expect(updateErrorKind(new Error("boom"))).toBe("other");
    expect(updateErrorKind("update-unbekannt: x")).toBe("other");
    expect(updateErrorKind(undefined)).toBe("other");
  });
});
