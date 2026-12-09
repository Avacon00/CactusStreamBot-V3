// @vitest-environment jsdom
/**
 * use-close-lifecycle (§176 / Welle 12): die Schließ-Entscheidung ist der
 * sicherheitskritische Teil des Fenster-Lebenszyklus, deshalb dreigeteilt:
 *
 * 1. `decideCloseAction` als VOLLSTÄNDIGE Matrix trayAvailable × behavior ×
 *    isDirty (12 Fälle = 2 × 3 × 2, ein Superset der geforderten 8) — reine
 *    Logik ohne Mocks. „Politik = tray, aber kein Tray" muss auf ask landen:
 *    ausblenden wäre ohne AppIndicator unerreichbar.
 * 2. Der Hook: Politik wird BEIM EVENT gelesen (kein Mount-Cache),
 *    unbekannte/fehlende Werte fallen auf ask zurück, automatische Aktionen
 *    rufen app_hide/app_quit, ein IPC-Fehler bleibt als Toast sichtbar, und
 *    außerhalb von Tauri (hier: listen schlägt fehl) ist der Hook harmlos.
 * 3. IDEMPOTENZ: Rust meldet dieselbe Schließen-Anfrage zweimal (sofort und
 *    erneut nach 1,5 s, weil `emit` fire-and-forget ist und Rust den
 *   Listener-Status nicht prüfen kann). Ein Zyklus beantwortet genau einmal —
 *    kein zweiter Invoke, kein zweites Öffnen, kein zweiter Toast, keine zweite
 *    Entscheidung — und bleibt danach wieder bedienbar (kein Dauer-Latch).
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as React from "react";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { CLOSE_BEHAVIORS } from "@cactus/contracts";
import { LANG_STORAGE_KEY } from "@/i18n/app-language";
import { LanguageProvider } from "@/i18n/i18n-provider";
import { useSettingsStore } from "@/stores/useSettingsStore";

const { listenMock, closeHandlers, ipcMock, settingsRepo, toastMock } = vi.hoisted(() => ({
  listenMock: vi.fn(),
  closeHandlers: [] as Array<(event: { payload: { trayAvailable?: boolean } }) => void>,
  ipcMock: vi.fn(),
  settingsRepo: { getAll: vi.fn(), set: vi.fn(), setMany: vi.fn() },
  toastMock: { error: vi.fn(), success: vi.fn(), loading: vi.fn(), message: vi.fn() },
}));

// Tauri-Eventlayer, IPC, Settings-Repo und Toast sind Attrappen: geprüft wird
// die Entscheidungs- und Reihenfolge-Logik, nicht eine echte Fensteraktion.
vi.mock("@tauri-apps/api/event", () => ({ listen: listenMock }));
vi.mock("@/services/ipc", () => ({ ipc: ipcMock }));
vi.mock("@/services/database/repositories/settings", () => ({ settingsRepo }));
vi.mock("@/components/ui/toast", () => ({ toast: toastMock }));

import {
  CLOSE_CYCLE_DEDUPE_MS,
  decideCloseAction,
  useCloseLifecycle,
  type CloseAction,
  type CloseDecisionInput,
} from "./use-close-lifecycle";

/** Rusts Retry-Abstand und Entscheidungsfrist (src-tauri/src/app/lifecycle.rs). */
const RUST_RETRY_MS = 1500;
const RUST_DECISION_TIMEOUT_MS = 3000;

type MatrixRow = Readonly<{ input: CloseDecisionInput; expected: CloseAction }>;

const MATRIX: readonly MatrixRow[] = [
  // ask fragt immer — Tray vorhanden oder nicht.
  { input: { trayAvailable: true, behavior: "ask", isDirty: false }, expected: "ask" },
  { input: { trayAvailable: false, behavior: "ask", isDirty: false }, expected: "ask" },
  { input: { trayAvailable: true, behavior: "ask", isDirty: true }, expected: "ask" },
  { input: { trayAvailable: false, behavior: "ask", isDirty: true }, expected: "ask" },
  // tray: ausblenden NUR mit echtem Tray.
  { input: { trayAvailable: true, behavior: "tray", isDirty: false }, expected: "hide" },
  { input: { trayAvailable: false, behavior: "tray", isDirty: false }, expected: "ask" },
  { input: { trayAvailable: true, behavior: "tray", isDirty: true }, expected: "ask" },
  { input: { trayAvailable: false, behavior: "tray", isDirty: true }, expected: "ask" },
  // quit beendet; ein dirty Entwurf überstimmt die Politik.
  { input: { trayAvailable: true, behavior: "quit", isDirty: false }, expected: "quit" },
  { input: { trayAvailable: false, behavior: "quit", isDirty: false }, expected: "quit" },
  { input: { trayAvailable: true, behavior: "quit", isDirty: true }, expected: "ask" },
  { input: { trayAvailable: false, behavior: "quit", isDirty: true }, expected: "ask" },
];

beforeAll(() => {
  // Sprache deterministisch festnageln — detectAppLang() fiele sonst auf den
  // jsdom-Browser-Locale zurück und die Toast-Texte wären Umgebungszufall.
  localStorage.setItem(LANG_STORAGE_KEY, "de");
});

beforeEach(() => {
  closeHandlers.length = 0;
  listenMock.mockReset();
  listenMock.mockImplementation(
    (_event: string, handler: (event: { payload: { trayAvailable?: boolean } }) => void) => {
      closeHandlers.push(handler);
      return Promise.resolve(vi.fn());
    },
  );
  ipcMock.mockReset();
  ipcMock.mockResolvedValue(undefined);
  settingsRepo.getAll.mockReset();
  settingsRepo.set.mockReset();
  toastMock.error.mockReset();
  useSettingsStore.setState({ isDirty: false });
});

afterEach(() => {
  // cleanup() fährt den Hook herunter: ohne globals gibt es kein Auto-Cleanup,
  // sonst blieben Listener und der Dedupe-Timer über Testgrenzen aktiv.
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

function wrapper(props: { children: React.ReactNode }): React.JSX.Element {
  return React.createElement(LanguageProvider, null, props.children);
}

/** Löst das von Rust gemeldete Schließen-Ereignis aus. */
function fireClose(payload: { trayAvailable?: boolean }): void {
  const handler = closeHandlers[0];
  if (!handler) throw new Error("Close-Listener wurde nicht registriert");
  handler({ payload });
}

/** Wartet, bis der Listener registriert ist (Race gegen den Mount). */
async function awaitListener(): Promise<void> {
  await waitFor(() => expect(listenMock).toHaveBeenCalledTimes(1));
}

/**
 * Echte FENSTERAKTIONEN, die der Renderer ausgelöst hat. Der Absegner
 * `app_close_ack` ist keine Aktion: Der Dialog-Pfad MELDET Rust zwingend, dass
 * die Anfrage übernommen ist — sonst entschiede der 3-Sekunden-Fallback
 * (ausblenden/beenden) über einer noch offenen Frage und „Abbrechen" wäre
 * wirkungslos. Tests, die „keine Aktion" behaupten wollen, prüfen deshalb
 * diese Liste und nicht den rohen ipc-Counter.
 */
function acted(): string[] {
  return ipcMock.mock.calls
    .map(([command]) => String(command))
    .filter((command) => command !== "app_close_ack");
}

/* --- Hilfen für Tests mit gefälschter Uhr ---------------------------------
 * testing-library `waitFor` erkennt Vitest-Sinon-Fake-Timers nicht (es prüft
 * auf jest) und würde bis zum Test-Timeout auf einen nie feuenden setTimeout
 * warten. Unter `vi.useFakeTimers()` deshalb NUR über die Uhr selbst spülen —
 * und immer in `act`, damit State-Updates aus dem Handler in der Test-Runde
 * landen.                                                                    */
async function tick(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

async function fireAndSettle(payload: { trayAvailable?: boolean }, ms = 0): Promise<void> {
  await act(async () => {
    fireClose(payload);
    await vi.advanceTimersByTimeAsync(ms);
  });
}

async function awaitListenerFakeClock(): Promise<void> {
  await tick(0);
  expect(listenMock).toHaveBeenCalledTimes(1);
}

describe("decideCloseAction — Matrix trayAvailable × behavior × isDirty", () => {
  it("deckt alle 12 Kombinationen ab", () => {
    expect(MATRIX).toHaveLength(12);
  });

  for (const row of MATRIX) {
    it(
      `trayAvailable=${String(row.input.trayAvailable)} behavior=${row.input.behavior} ` +
        `isDirty=${String(row.input.isDirty)} liefert ${row.expected}`,
      () => {
        expect(decideCloseAction(row.input)).toBe(row.expected);
      },
    );
  }

  it("dirty-Entwurf überstimmt JEDE Politik (kein stiller Entwurfsverlust, §06)", () => {
    for (const behavior of CLOSE_BEHAVIORS) {
      for (const trayAvailable of [true, false]) {
        expect(decideCloseAction({ trayAvailable, behavior, isDirty: true })).toBe("ask");
      }
    }
  });

  it("tray ohne funktionierenden Tray bleibt ehrlich: ask, niemals hide", () => {
    expect(decideCloseAction({ trayAvailable: false, behavior: "tray", isDirty: false })).toBe("ask");
  });
});

describe("useCloseLifecycle — Behandlung des close-requested-Ereignisses", () => {
  it("liest die Politik beim Ereignis, nicht beim Mount", async () => {
    settingsRepo.getAll.mockResolvedValue({ "app.closeBehavior": "tray" });
    renderHook(() => useCloseLifecycle(), { wrapper });
    expect(settingsRepo.getAll).not.toHaveBeenCalled();

    fireClose({ trayAvailable: true });
    await waitFor(() => expect(ipcMock).toHaveBeenCalledWith("app_hide"));
    expect(settingsRepo.getAll).toHaveBeenCalledTimes(1);
  });

  it("eine geänderte Wahl wirkt sofort: der nächste Zyklus nutzt die neue Politik", async () => {
    vi.useFakeTimers();
    settingsRepo.getAll.mockResolvedValue({ "app.closeBehavior": "tray" });
    renderHook(() => useCloseLifecycle(), { wrapper });
    await awaitListenerFakeClock();

    await fireAndSettle({ trayAvailable: true }, RUST_DECISION_TIMEOUT_MS);
    expect(ipcMock).toHaveBeenCalledTimes(1);
    expect(ipcMock).toHaveBeenCalledWith("app_hide");

    // Die Settings-Karte persistiert sofort; der nächste echte Schließen-Klick
    // (nach dem Idempotenz-Fenster) muss die neue Politik lesen — nicht die von
    // früher aus einem Mount-Cache.
    settingsRepo.getAll.mockResolvedValue({ "app.closeBehavior": "quit" });
    await fireAndSettle({ trayAvailable: true });
    expect(ipcMock).toHaveBeenCalledTimes(2);
    expect(ipcMock).toHaveBeenLastCalledWith("app_quit");
    expect(settingsRepo.getAll).toHaveBeenCalledTimes(2);
  });

  it("Politik quit ruft app_quit ohne Dialog", async () => {
    settingsRepo.getAll.mockResolvedValue({ "app.closeBehavior": "quit" });
    const { result } = renderHook(() => useCloseLifecycle(), { wrapper });

    fireClose({ trayAvailable: true });
    await waitFor(() => expect(ipcMock).toHaveBeenCalledWith("app_quit"));
    expect(result.current.open).toBe(false);
  });

  it("dirty-Entwurf: Dialog statt stiller quit-Aktion, kein IPC", async () => {
    settingsRepo.getAll.mockResolvedValue({ "app.closeBehavior": "quit" });
    useSettingsStore.setState({ isDirty: true });
    const { result } = renderHook(() => useCloseLifecycle(), { wrapper });

    fireClose({ trayAvailable: true });
    await waitFor(() => expect(result.current.open).toBe(true));
    expect(acted()).toEqual([]);
    expect(result.current.isDirty).toBe(true);
    expect(result.current.trayAvailable).toBe(true);
  });

  it("Politik tray ohne Tray öffnet den Dialog mit trayAvailable=false", async () => {
    settingsRepo.getAll.mockResolvedValue({ "app.closeBehavior": "tray" });
    const { result } = renderHook(() => useCloseLifecycle(), { wrapper });

    fireClose({ trayAvailable: false });
    await waitFor(() => expect(result.current.open).toBe(true));
    expect(result.current.trayAvailable).toBe(false);
    expect(acted()).toEqual([]);
  });

  it("unbekannte oder fehlende Werte fallen auf ask zurück", async () => {
    const cases: ReadonlyArray<Record<string, unknown>> = [
      { "app.closeBehavior": "minimize" },
      {},
      { "app.closeBehavior": null },
      { "app.closeBehavior": 2 },
    ];
    for (const stored of cases) {
      closeHandlers.length = 0;
      ipcMock.mockClear();
      settingsRepo.getAll.mockResolvedValue(stored);
      const { result, unmount } = renderHook(() => useCloseLifecycle(), { wrapper });

      fireClose({ trayAvailable: true });
      await waitFor(() => expect(result.current.open).toBe(true));
      expect(acted()).toEqual([]);
      unmount();
    }
  });

  it("Lesefehler in den Settings führt zu nachfragen, nicht zu einer automatischen Aktion", async () => {
    settingsRepo.getAll.mockRejectedValue(new Error("database is locked"));
    const { result } = renderHook(() => useCloseLifecycle(), { wrapper });

    fireClose({ trayAvailable: true });
    await waitFor(() => expect(result.current.open).toBe(true));
    expect(acted()).toEqual([]);
  });

  it("ein fehlgeschlagenes app_hide bleibt sichtbar (Toast), wird nicht geschluckt", async () => {
    settingsRepo.getAll.mockResolvedValue({ "app.closeBehavior": "tray" });
    ipcMock.mockRejectedValue(new Error("app_hide not registered"));
    renderHook(() => useCloseLifecycle(), { wrapper });

    fireClose({ trayAvailable: true });
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledTimes(1));
    expect(String(toastMock.error.mock.calls[0]?.[0])).toContain("app_hide not registered");
  });

  it("ein fehlendes Payload-Feld wird nicht als vorhandener Tray gelesen", async () => {
    settingsRepo.getAll.mockResolvedValue({ "app.closeBehavior": "tray" });
    const { result } = renderHook(() => useCloseLifecycle(), { wrapper });

    fireClose({});
    await waitFor(() => expect(result.current.open).toBe(true));
    expect(acted()).toEqual([]);
  });

  it("Abbrechen schließt den Dialog, ohne eine Aktion auszulösen", async () => {
    settingsRepo.getAll.mockResolvedValue({ "app.closeBehavior": "ask" });
    const { result } = renderHook(() => useCloseLifecycle(), { wrapper });

    fireClose({ trayAvailable: true });
    await waitFor(() => expect(result.current.open).toBe(true));

    act(() => {
      result.current.onOpenChange(false);
    });
    await waitFor(() => expect(result.current.open).toBe(false));
    expect(acted()).toEqual([]);
  });

  it("der Dialog-Pfad segnet die Anfrage ab, sonst entschiede der Fallback über der offenen Frage", async () => {
    settingsRepo.getAll.mockResolvedValue({ "app.closeBehavior": "ask" });
    const { result } = renderHook(() => useCloseLifecycle(), { wrapper });
    await awaitListener();

    fireClose({ trayAvailable: true });
    await waitFor(() => expect(ipcMock).toHaveBeenCalledWith("app_close_ack"));

    // Absegner JA, Fensteraktion NEIN: Rust darf für diese Anfrage nicht mehr
    // selbst entscheiden, der Nutzer tut es.
    expect(result.current.open).toBe(true);
    expect(acted()).toEqual([]);
  });

  it("außerhalb von Tauri (listen schlägt fehl): kein Crash und kein Fehlerton beim Start", async () => {
    listenMock.mockImplementation(() => Promise.reject(new Error("__TAURI_INTERNALS__ missing")));
    const { result } = renderHook(() => useCloseLifecycle(), { wrapper });

    await awaitListener();
    expect(result.current.open).toBe(false);
    expect(toastMock.error).not.toHaveBeenCalled();
    expect(settingsRepo.getAll).not.toHaveBeenCalled();
  });

  it("Unmount entregistriert den Listener", async () => {
    const unlisten = vi.fn();
    listenMock.mockImplementation(
      (_event: string, handler: (event: { payload: { trayAvailable?: boolean } }) => void) => {
        closeHandlers.push(handler);
        return Promise.resolve(unlisten);
      },
    );
    const { unmount } = renderHook(() => useCloseLifecycle(), { wrapper });

    await awaitListener();
    // Der unlisten-Handle kommt aus dem Promise — Microtask-Runden abwarten.
    await Promise.resolve();
    await Promise.resolve();
    unmount();
    expect(unlisten).toHaveBeenCalledTimes(1);
  });
});

describe("useCloseLifecycle — Idempotenz gegen Rusts Doppel-Meldung", () => {
  it("zwei Meldungen derselben Anfrage führen zu genau EINER Aktion", async () => {
    settingsRepo.getAll.mockResolvedValue({ "app.closeBehavior": "quit" });
    renderHook(() => useCloseLifecycle(), { wrapper });
    await awaitListener();

    fireClose({ trayAvailable: true });
    fireClose({ trayAvailable: true });

    await waitFor(() => expect(ipcMock).toHaveBeenCalledWith("app_quit"));
    expect(ipcMock).toHaveBeenCalledTimes(1);
    // Eine Aktion, aber auch genau EINE Entscheidung und kein Toast.
    expect(settingsRepo.getAll).toHaveBeenCalledTimes(1);
    expect(toastMock.error).not.toHaveBeenCalled();
  });

  it("Rusts Retry nach 1,5 s beantwortet dieselbe Anfrage nicht erneut", async () => {
    vi.useFakeTimers();
    settingsRepo.getAll.mockResolvedValue({ "app.closeBehavior": "tray" });
    renderHook(() => useCloseLifecycle(), { wrapper });
    await awaitListenerFakeClock();

    await fireAndSettle({ trayAvailable: true });
    expect(ipcMock).toHaveBeenCalledTimes(1);

    // Der Retry läuft erst nach 1,5 s auf, wenn der erste Aufruf längst
    // aufgelöst ist — eine reine „läuft noch"-Sperre würde hier ein zweites
    // app_hide senden.
    await tick(RUST_RETRY_MS);
    await fireAndSettle({ trayAvailable: true });
    expect(ipcMock).toHaveBeenCalledTimes(1);
    expect(settingsRepo.getAll).toHaveBeenCalledTimes(1);

    // Bis zu Rusts Entscheidungsfrist bleibt es bei genau einer Antwort.
    await tick(RUST_DECISION_TIMEOUT_MS);
    expect(ipcMock).toHaveBeenCalledTimes(1);
  });

  it("läuft die Aktion noch, zündet die zweite Meldung keinen zweiten Invoke", async () => {
    settingsRepo.getAll.mockResolvedValue({ "app.closeBehavior": "tray" });
    ipcMock.mockImplementation(() => new Promise<undefined>(() => undefined)); // hängt
    renderHook(() => useCloseLifecycle(), { wrapper });
    await awaitListener();

    fireClose({ trayAvailable: true });
    await waitFor(() => expect(ipcMock).toHaveBeenCalledWith("app_hide"));

    fireClose({ trayAvailable: true });
    await Promise.resolve();
    expect(ipcMock).toHaveBeenCalledTimes(1);
  });

  it("offener Dialog: die zweite Meldung öffnet nichts neu und überschreibt nichts", async () => {
    settingsRepo.getAll.mockResolvedValue({ "app.closeBehavior": "ask" });
    const { result } = renderHook(() => useCloseLifecycle(), { wrapper });
    await awaitListener();

    fireClose({ trayAvailable: true });
    await waitFor(() => expect(result.current.open).toBe(true));
    const first = { ...result.current };

    // Retry mit anderem Payload: die gezeigten Werte bleiben die der ersten Meldung.
    fireClose({ trayAvailable: false });
    await Promise.resolve();
    expect(result.current).toEqual(first);
    expect(settingsRepo.getAll).toHaveBeenCalledTimes(1);
    // Die erste Meldung durfte nur den Absegner senden — der Retry nichts Neues.
    expect(acted()).toEqual([]);
    expect(ipcMock).toHaveBeenCalledTimes(1);
    expect(ipcMock).toHaveBeenCalledWith("app_close_ack");
    expect(toastMock.error).not.toHaveBeenCalled();
  });

  it("ein fehlgeschlagenes app_quit toastet genau einmal, auch bei Doppel-Meldung", async () => {
    settingsRepo.getAll.mockResolvedValue({ "app.closeBehavior": "quit" });
    ipcMock.mockRejectedValue(new Error("command unavailable"));
    renderHook(() => useCloseLifecycle(), { wrapper });
    await awaitListener();

    fireClose({ trayAvailable: true });
    fireClose({ trayAvailable: true });
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledTimes(1));
    expect(ipcMock).toHaveBeenCalledTimes(1);
  });

  it("nach einem Abbruch schießt der Retry die Frage nicht wieder aufs", async () => {
    vi.useFakeTimers();
    settingsRepo.getAll.mockResolvedValue({ "app.closeBehavior": "ask" });
    const { result } = renderHook(() => useCloseLifecycle(), { wrapper });
    await awaitListenerFakeClock();

    await fireAndSettle({ trayAvailable: true });
    expect(result.current.open).toBe(true);

    act(() => {
      result.current.onOpenChange(false);
    });
    expect(result.current.open).toBe(false);

    // Der Abbruch liegt VOR dem Retry: nur „Frage nicht mehr offen" zu prüfen
    // würde sie bei 1,5 s wieder aufschießen — das Zyklus-Fenster verhindert das.
    await tick(RUST_RETRY_MS);
    await fireAndSettle({ trayAvailable: true });
    expect(result.current.open).toBe(false);
    expect(settingsRepo.getAll).toHaveBeenCalledTimes(1);
  });

  it("kein Dauer-Latch: ein zweiter Schließen-Klick nach dem Fenster wirkt wieder", async () => {
    vi.useFakeTimers();
    settingsRepo.getAll.mockResolvedValue({ "app.closeBehavior": "tray" });
    const { result } = renderHook(() => useCloseLifecycle(), { wrapper });
    await awaitListenerFakeClock();

    await fireAndSettle({ trayAvailable: true }, CLOSE_CYCLE_DEDUPE_MS + 500);
    expect(ipcMock).toHaveBeenCalledTimes(1);

    // Nach dem Ausblenden zurückgeholt und erneut geschlossen: neue Anfrage,
    // wieder eine Aktion — sonst wäre die App für immer taub.
    await fireAndSettle({ trayAvailable: true });
    expect(ipcMock).toHaveBeenCalledTimes(2);
    expect(result.current.open).toBe(false);
  });

  it("das Idempotenz-Fenster liegt zwischen Rusts Retry und seiner Entscheidungsfrist", () => {
    // Der Retry (1,5 s) MUSS abgedeckt sein, die Entscheidungsfrist (3 s) darf
    // nicht erreicht werden — sonst beantwortet der Renderer dieselbe Anfrage
    // doppelt oder blockiert den nächsten echten Schließen-Klick.
    expect(CLOSE_CYCLE_DEDUPE_MS).toBeGreaterThan(RUST_RETRY_MS);
    expect(CLOSE_CYCLE_DEDUPE_MS).toBeLessThan(RUST_DECISION_TIMEOUT_MS);
  });
});
