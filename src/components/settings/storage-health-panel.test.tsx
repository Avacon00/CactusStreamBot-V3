// @vitest-environment jsdom
/**
 * StorageHealthPanel (§06, Befund 11.11.): nicht gespeicherte
 * Nebeninformationen werden sichtbar — mit Zeit, Scope und unveränderter
 * Meldung, in Worten, die ohne Technikwissen verständlich sind.
 *
 * WICHTIG — Reihenfolge: `storage-health` zählt modulglobal und bietet keinen
 * Reset. Die Tests laufen deshalb in Deklarationsreihenfolge und bauen auf dem
 * jeweils erreichten Zählerstand auf (erst „0 Verluste", dann Meldungen).
 */

import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { LANG_STORAGE_KEY } from "@/i18n/app-language";
import { LanguageProvider } from "@/i18n/i18n-provider";
import { reportStorageFailure } from "@/services/database/storage-health";
import { useUiStore } from "@/stores/useUiStore";
import { StorageHealthPanel } from "./storage-health-panel";

beforeAll(() => {
  // Sprache deterministisch festnageln — detectAppLang() fiele sonst auf den
  // jsdom-Browser-Locale (en-US) zurück.
  localStorage.setItem(LANG_STORAGE_KEY, "de");
  // reportStorageFailure loggt bewusst per console.warn; im Test nur Rauschen.
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(() => {
  cleanup();
  useUiStore.getState().setStreamerMode(false);
});

function renderPanel(): void {
  render(
    <LanguageProvider>
      <StorageHealthPanel />
    </LanguageProvider>,
  );
}

describe("StorageHealthPanel (§06)", () => {
  it("bei 0 Verlusten: positive, belegte Aussage — und keine erfundene Liste", () => {
    renderPanel();
    expect(screen.getByText("Nicht gespeicherte Einträge")).toBeTruthy();
    expect(screen.queryByText(/nicht tödlich/i)).toBeNull();
    expect(screen.getByText("Seit dem Start der App wurde alles gespeichert.")).toBeTruthy();
    expect(screen.queryByRole("list")).toBeNull();
    // Nichts wird erfunden: keine Zählerangabe, kein Warnhinweis.
    expect(screen.queryByText(/Nicht gespeicherte Einträge seit/)).toBeNull();
  });

  it("zeigt Gesamtzahl, Zeit, Scope und die unveränderte Meldung", () => {
    act(() => {
      reportStorageFailure("tts_history.insert", new Error("database is locked"));
    });
    renderPanel();

    expect(screen.getByText("Nicht gespeicherte Einträge seit dem Start der App: 1")).toBeTruthy();
    const items = screen.getAllByRole("listitem");
    expect(items).toHaveLength(1);
    const item = items[0];
    if (!item) throw new Error("listitem fehlt");
    expect(within(item).getByText("tts_history.insert")).toBeTruthy();
    // Meldung UNVERÄNDERT aus dem DB-Fehler — keine erfundene Ursache (§06).
    expect(within(item).getByText("database is locked")).toBeTruthy();
    // Zeitstempel vorhanden (Intl-Format, hier nicht inhaltlich festgenagelt).
    const timeSpans = item.querySelectorAll("span");
    expect(timeSpans).toHaveLength(1);
    expect((timeSpans[0]?.textContent ?? "").trim().length).toBeGreaterThan(0);
  });

  it("nennt den neuesten Eintrag zuerst", () => {
    act(() => {
      reportStorageFailure("session_recap.append", new Error("zweiter Verlust"));
    });
    renderPanel();

    const items = screen.getAllByRole("listitem");
    expect(items).toHaveLength(2);
    const first = items[0];
    if (!first) throw new Error("erstes listitem fehlt");
    expect(within(first).getByText("session_recap.append")).toBeTruthy();
  });

  it("aktualisiert sich live über das Abo (und meldet nach dem Unmount nichts mehr)", async () => {
    renderPanel();
    expect(screen.queryByText(/dritter Verlust/)).toBeNull();

    act(() => {
      reportStorageFailure("settings.backupMeta", new Error("dritter Verlust"));
    });
    await waitFor(() => expect(screen.getByText("dritter Verlust")).toBeTruthy());

    // Unmount löst das Abo: ein weiterer Verlust darf nicht mehr in einen
    // nicht mehr existierenden State schreiben (kein act()-Warning).
    cleanup();
    const warnSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    act(() => {
      reportStorageFailure("after.unmount", new Error("nach dem Unmount"));
    });
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it("Streamer-Modus maskiert die Meldung, der Scope bleibt lesbar", () => {
    useUiStore.getState().setStreamerMode(true);
    renderPanel();

    // SQLite-Meldungen können absolute Pfade samt Benutzername enthalten.
    expect(screen.queryByText("database is locked")).toBeNull();
    expect(screen.getAllByText("••••").length).toBeGreaterThan(0);
    expect(screen.getAllByText("tts_history.insert").length).toBeGreaterThan(0);
  });

  it("spricht die Ringpuffer-Kürzung aus, statt sie zu verschweigen", () => {
    act(() => {
      // Puffergrenze des Services ist 50 — bewusst darüber gehen.
      for (let i = 0; i < 55; i += 1) reportStorageFailure("test.overflow", i);
    });
    renderPanel();

    const alert = screen.getByRole("status");
    // 1 (tts) + 1 (recap) + 1 (backupMeta) + 1 (after.unmount) + 55 = 59
    expect(alert.textContent).toContain("Nicht gespeicherte Einträge seit dem Start der App: 59");
    expect(alert.textContent).toContain("Aufgeführt sind die letzten 50.");
    expect(screen.getAllByRole("listitem")).toHaveLength(50);
  });
});
