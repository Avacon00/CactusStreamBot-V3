// @vitest-environment jsdom

/**
 * OBS-Statistik-Widget (§3.8a): gezeigt wird nur, was `GetStats` geliefert hat.
 * Kein Wert ohne OBS-Verbindung, keine 0 für ein Feld, das OBS nicht nennt,
 * und die drei V2-Spalten (Bitrate/Verzögerung/Durchschnitts-FPS) werden als
 * nicht geliefert benannt statt erfüllt.
 */

import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { LANG_STORAGE_KEY } from "@/i18n/app-language";
import { LanguageProvider } from "@/i18n/i18n-provider";
import { obsStatsService } from "@/services/obs/stats";
import { useConnectionStore } from "@/stores/useConnectionStore";

const { request, connected } = vi.hoisted(() => ({
  request: vi.fn<(type: string) => Promise<Record<string, unknown>>>(),
  connected: vi.fn<() => boolean>(() => true),
}));

vi.mock("@/services/obs/client", () => ({
  obsClient: { request, isConnected: connected },
}));

import { ObsStatsWidget } from "./obs-stats-widget";

/** Antwort wie von obs-websocket 5.0.0 dokumentiert (11 Zahlenfelder). */
const FULL = {
  cpuUsage: 4.5,
  memoryUsage: 512.25,
  availableDiskSpace: 40960,
  activeFps: 59.94,
  averageFrameRenderTime: 6.4,
  renderSkippedFrames: 3,
  renderTotalFrames: 100,
  outputSkippedFrames: 1,
  outputTotalFrames: 60,
  webSocketSessionIncomingMessages: 12,
  webSocketSessionOutgoingMessages: 9,
};

function show(): ReturnType<typeof render> {
  return render(
    <LanguageProvider>
      <ObsStatsWidget />
    </LanguageProvider>,
  );
}

async function read(answer: Record<string, unknown> | Error): Promise<void> {
  if (answer instanceof Error) request.mockRejectedValueOnce(answer);
  else request.mockResolvedValueOnce(answer);
  await act(async () => {
    await obsStatsService.readOnce();
  });
}

beforeEach(() => {
  localStorage.setItem(LANG_STORAGE_KEY, "de");
  // Default-Antwort: die erste Lesung beim Mount (siehe obs-stats-widget.tsx)
  // soll nichts erfinden; die Tests speisen ihre Antwort explizit nach.
  request.mockReset().mockResolvedValue({});
  connected.mockReset().mockReturnValue(true);
  useConnectionStore.setState({
    obs: {
      state: "connected",
      detail: "127.0.0.1:4455",
      checkedAt: new Date().toISOString(),
    },
  });
  obsStatsService.stop(); // Polling aus + Lesewerte weg (Isolation zwischen Tests)
});

afterEach(() => {
  cleanup();
  obsStatsService.stop();
  useConnectionStore.setState({
    obs: { state: "not-configured", checkedAt: new Date().toISOString() },
  });
});

describe("ObsStatsWidget", () => {
  it("ohne OBS-Verbindung: kein Wert, sondern der unverbundene Zustand", async () => {
    await read(FULL); // ein gelesener Snapshot …
    const callsWhileConnected = request.mock.calls.length;
    connected.mockReturnValue(false); // OBS weg → der Dienst verwirft die Lesewerte
    useConnectionStore.setState({
      obs: {
        state: "disconnected",
        detail: "OBS closed the connection",
        checkedAt: new Date().toISOString(),
      },
    });
    await act(async () => {
      await obsStatsService.readOnce(); // … muss einem Trennen sauber weichen
    });

    show();
    expect(screen.getByText(/OBS ist nicht verbunden/)).toBeVisible();
    // Ins Leere getrennt fragen: kein weiterer Request nach dem Trennen.
    expect(request.mock.calls).toHaveLength(callsWhileConnected);
    expect(document.body.textContent).not.toMatch(/59,94/);
  });

  it("mit Antwort: FPS, Renderzeit, übersprungene Bilder (CPU/RAM/Platte liegen im Widget Systemauslastung)", async () => {
    await read(FULL); // erst gelesen, dann gerendert (readOnce ignoriert Überlappungen)
    const view = show();

    expect(view.container.textContent).toContain("59,94 fps");
    expect(view.container.textContent).toContain("6,4 ms");
    expect(view.container.textContent).toContain("1 / 60"); // Ausgabe übersprungen/gesamt
    expect(view.container.textContent).toContain("3 / 100"); // Rendering übersprungen/gesamt
    expect(view.container.textContent).not.toContain("512,25 MB");
    expect(
      screen.getByText(/Bitrate, Verzögerung und Durchschnitts-FPS/),
    ).toBeInTheDocument();
  });

  it("Feld fehlt bei OBS: Zeile fehlt — und wird nicht mit 0 gefüllt", async () => {
    const partial: Record<string, unknown> = { ...FULL };
    delete partial["cpuUsage"];
    delete partial["outputSkippedFrames"];
    delete partial["outputTotalFrames"];

    await read(partial);
    const view = show();

    const text = view.container.textContent ?? "";
    expect(text).toContain("59,94 fps");
    expect(text).not.toMatch(/^\s*0\s*$/m);
    expect(text).not.toContain("0 / 0");
  });

  it("OBS lehnt den Request ab: Alert mit dem OBS-Grund, keine Zahlen", async () => {
    await read(
      new Error(
        "OBS request failed (GetStats, code 204): Unknown request type",
      ),
    );
    const view = show();

    expect(screen.getByRole("alert").textContent).toContain(
      "Unknown request type",
    );
    expect(view.container.textContent).not.toContain("59,94 fps");
  });

  it("erste Lesung läuft: Ladezustand statt alter Werte", async () => {
    let release: (value: Record<string, unknown>) => void = () => undefined;
    request.mockImplementation(
      () =>
        new Promise<Record<string, unknown>>((resolve) => {
          release = resolve;
        }),
    );
    const pending = obsStatsService.readOnce(); // state "reading", noch kein Ergebnis
    const view = show();
    expect(view.container.textContent).toContain("Wird geladen …");

    release(FULL);
    await act(async () => {
      await pending;
    });
    expect(view.container.textContent).toContain("59,94 fps");
  });

  it("ohne frischen Lesewert holt das Widget die erste Antwort selbst", async () => {
    request.mockResolvedValue(FULL);
    const view = show(); // Zustand "unknown" + verbunden → Mount-Lesung (§3.8a)
    await waitFor(() => expect(request).toHaveBeenCalledWith("GetStats"));
    await waitFor(() =>
      expect(view.container.textContent).toContain("59,94 fps"),
    );
  });
});

describe("Überlastungs-Ampel (Redesign v3, Etappe 2)", () => {
  it("zeigt „Hoch“ ab 1 % übersprungener Bilder (Schwellen 1 % / 5 %)", async () => {
    await read(FULL); // Ausgabe 1/60 = 1,7 %, Rendering 3/100 = 3 % ⇒ Hoch
    show();
    const light = screen.getByTestId("obs-load-level");
    expect(light.getAttribute("data-level")).toBe("high");
    expect(light.textContent).toContain("Hoch");
  });

  it("grün bei fehlenden Verlusten, rot ab 5 %", async () => {
    await read({ ...FULL, renderSkippedFrames: 0, outputSkippedFrames: 0 });
    const first = show();
    expect(
      screen.getByTestId("obs-load-level").getAttribute("data-level"),
    ).toBe("ok");
    first.unmount();

    await read({ ...FULL, renderSkippedFrames: 10, renderTotalFrames: 100 });
    show();
    expect(
      screen.getByTestId("obs-load-level").getAttribute("data-level"),
    ).toBe("critical");
  });

  it("ohne gelieferte Bildzähler keine Ampel statt „grün“", async () => {
    const partial: Record<string, unknown> = { ...FULL };
    for (const key of [
      "renderSkippedFrames",
      "renderTotalFrames",
      "outputSkippedFrames",
      "outputTotalFrames",
    ]) {
      delete partial[key];
    }
    await read(partial);
    show();
    expect(screen.queryByTestId("obs-load-level")).toBeNull();
  });
});
