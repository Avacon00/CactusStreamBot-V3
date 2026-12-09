import { describe, expect, it } from "vitest";
import tauri from "../../src-tauri/tauri.conf.json";
import { validateBaseUrl } from "@/services/cloud/sync";
import { isLocalEndpoint, LOCAL_ENDPOINT_HOSTS } from "./local-endpoint";

const connectSrc = /connect-src ([^;]*)/.exec(tauri.app.security.csp)?.[1]?.split(" ") ?? [];

describe("lokale Endpunkte", () => {
  it("die Netzwerkrichtlinie erlaubt genau die Hosts, die die Prüfung annimmt", () => {
    for (const host of LOCAL_ENDPOINT_HOSTS) expect(connectSrc).toContain(`http://${host}:*`);
  });

  it("nimmt diesen Rechner an und sonst nichts", () => {
    expect(isLocalEndpoint(new URL("http://localhost:5000"))).toBe(true);
    expect(isLocalEndpoint(new URL("https://127.0.0.1/tts"))).toBe(true);
    for (const url of ["https://piper.example.org", "http://192.168.1.20:5000", "http://[::1]:5000"]) {
      expect(isLocalEndpoint(new URL(url)), url).toBe(false);
    }
  });

  it("Cloud-Adresse: dieselbe Entscheidung, mit eigenem Grund", () => {
    const allowed = { allowInsecureLoopback: true };
    expect(validateBaseUrl("http://localhost:9700", allowed)).toBeNull();
    expect(validateBaseUrl("https://sync.example.org", allowed)).toBe("not-local");
    expect(validateBaseUrl("http://[::1]:9700", allowed)).toBe("not-local");
    expect(validateBaseUrl("http://sync.example.org", allowed)).toBe("insecure-not-loopback");
  });
});
