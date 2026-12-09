// @vitest-environment jsdom
/**
 * Systemauslastung (Redesign v3): CPU, RAM, GPU mit VRAM und der OBS-Aufnahme-Datenträger
 * aus dem Rust-Command `system_stats`. Fehlende Werte stehen als „Keine Daten“ da.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { LANG_STORAGE_KEY } from "@/i18n/app-language";
import { LanguageProvider } from "@/i18n/i18n-provider";
import { useConnectionStore } from "@/stores/useConnectionStore";

const { request, read } = vi.hoisted(() => ({
  request: vi.fn<(type: string) => Promise<Record<string, unknown>>>(),
  read: vi.fn(),
}));
vi.mock("@/services/obs/client", () => ({ obsClient: { request } }));
vi.mock("@/services/system", () => ({ systemStatsService: { read } }));

import { SystemLoadWidget, formatGigabytes } from "./system-load-widget";

const GB = 1024 ** 3;

function show(): void {
  render(
    <LanguageProvider>
      <SystemLoadWidget />
    </LanguageProvider>,
  );
}

function setObs(state: "connected" | "disconnected"): void {
  useConnectionStore.setState({ obs: { state, detail: "", checkedAt: new Date().toISOString() } });
}

beforeEach(() => {
  localStorage.setItem(LANG_STORAGE_KEY, "de");
  request.mockReset().mockResolvedValue({ recordDirectory: "/media/games/obs" });
  read.mockReset().mockResolvedValue({
    cpuName: "AMD Ryzen 7 9800X3D",
    cpuPercent: 23.4,
    memoryUsedBytes: 9.3 * GB,
    memoryTotalBytes: 16 * GB,
    gpu: { name: "AMD Radeon RX 9070 XT", percent: 41, vramUsedBytes: 3.2 * GB, vramTotalBytes: 8 * GB },
    disk: { mountPoint: "/media/games", kind: "SSD", totalBytes: 953 * GB, freeBytes: 412 * GB },
  });
  setObs("connected");
});
afterEach(() => {
  cleanup();
  localStorage.removeItem(LANG_STORAGE_KEY);
});

describe("SystemLoadWidget", () => {
  it("zeigt CPU, RAM, GPU und den OBS-Datenträger mit Prozent und Zusatzzeile", async () => {
    show();
    await waitFor(() => expect(read).toHaveBeenCalledWith("/media/games/obs"));
    expect(await within(screen.getByTestId("load-cpu")).findByText("23 %")).toBeVisible();
    expect(within(screen.getByTestId("load-cpu")).getByText(": AMD Ryzen 7 9800X3D")).toBeVisible();
    expect(within(screen.getByTestId("load-memory")).getByText("58 %")).toBeVisible();
    expect(within(screen.getByTestId("load-memory")).getByText("9,3 / 16,0 GB")).toBeVisible();
    expect(within(screen.getByTestId("load-gpu")).getByText("41 %")).toBeVisible();
    expect(within(screen.getByTestId("load-gpu")).getByText(": AMD Radeon RX 9070 XT")).toBeVisible();
    expect(within(screen.getByTestId("load-gpu")).getByText("VRAM 3,2 / 8,0 GB")).toBeVisible();
    expect(within(screen.getByTestId("load-disk")).getByText("57 %")).toBeVisible();
    expect(within(screen.getByTestId("load-disk")).getByText("SSD · 412,0 GB frei von 953,0 GB")).toBeVisible();
  });

  it("zeigt ohne GPU-Messung und ohne OBS ehrlich keine Zahlen", async () => {
    setObs("disconnected");
    read.mockResolvedValue({ cpuPercent: 5, memoryUsedBytes: GB, memoryTotalBytes: 4 * GB, gpu: null, disk: null });
    show();
    await waitFor(() => expect(read).toHaveBeenCalledWith(null));
    expect(await within(screen.getByTestId("load-gpu")).findByText("Keine Daten")).toBeVisible();
    expect(within(screen.getByTestId("load-disk")).getByText("Keine Daten")).toBeVisible();
    expect(screen.getByText(/OBS ist nicht verbunden/)).toBeVisible();
    expect(request).not.toHaveBeenCalled();
  });

  it("formatGigabytes rundet auf eine Nachkommastelle", () => {
    expect(formatGigabytes(9.3 * GB, "de")).toBe("9,3 GB");
    expect(formatGigabytes(16 * GB, "en")).toBe("16.0 GB");
  });
});
