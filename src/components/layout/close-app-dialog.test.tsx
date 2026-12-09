// @vitest-environment jsdom
/**
 * CloseAppDialog (§176 / Welle 12): der Dialog ist die einzige Stelle, an der
 * ein Schließen NACH der Entscheidung wirklich ausgeführt wird. Gesichert werden:
 *
 * - Die Tray-Aktion existiert nur, wenn Rust einen erreichbaren Tray meldet —
 *   und die Beschreibung behauptet ohne Tray nicht, es laufe dort etwas weiter.
 * - Ungespeicherte Einstellungen werden VOR jeder Aktion sichtbar gewarnt.
 * - „Nicht mehr fragen" persistiert die GEWÄHLTE Aktion als app.closeBehavior
 *   über settingsRepo (nicht über den Draft-Store); „Abbrechen" persistiert
 *   nichts und löst keine Aktion aus.
 * - Ein IPC-Fehler bleibt sichtbar und der Dialog offen (§06/§08).
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { LANG_STORAGE_KEY } from "@/i18n/app-language";
import { LanguageProvider } from "@/i18n/i18n-provider";

const { ipcMock, settingsRepo, toastMock } = vi.hoisted(() => ({
  ipcMock: vi.fn(),
  settingsRepo: { getAll: vi.fn(), set: vi.fn(), setMany: vi.fn() },
  toastMock: { error: vi.fn(), success: vi.fn(), loading: vi.fn(), message: vi.fn() },
}));

vi.mock("@/services/ipc", () => ({ ipc: ipcMock }));
vi.mock("@/services/database/repositories/settings", () => ({ settingsRepo }));
vi.mock("@/components/ui/toast", () => ({ toast: toastMock }));

import { CloseAppDialog } from "./close-app-dialog";

/**
 * jsdom bringt PointerEvent/ResizeObserver/Capture-APIs nicht mit — Radix
 * Dialog (DismissableLayer + react-remove-scroll) erwartet sie. Nur
 * Test-Infrastruktur, kein Produktverhalten (Muster aus confirm-dialog.test).
 */
beforeAll(() => {
  localStorage.setItem(LANG_STORAGE_KEY, "de");

  const w = window as unknown as Record<string, unknown>;
  if (!w.ResizeObserver) {
    w.ResizeObserver = class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    };
  }
  if (!w.PointerEvent) {
    w.PointerEvent = class PointerEvent extends MouseEvent {};
  }
  const proto = Element.prototype as Element & {
    hasPointerCapture?: (id: number) => boolean;
    setPointerCapture?: (id: number) => void;
    releasePointerCapture?: (id: number) => void;
    scrollIntoView?: () => void;
  };
  proto.hasPointerCapture ??= () => false;
  proto.setPointerCapture ??= () => {};
  proto.releasePointerCapture ??= () => {};
  proto.scrollIntoView ??= () => {};
});

beforeEach(() => {
  // NICHT nur clearAllMocks: ein mockRejectedValue aus einem Vorwärtstest bliebe
  // als Implementierung erhalten und würde die Aktion eines Folgetests verändern
  // (der Fehler-Toast käme doppelt, die Aktion fiele weg).
  ipcMock.mockReset();
  ipcMock.mockResolvedValue(undefined);
  settingsRepo.getAll.mockReset();
  settingsRepo.getAll.mockResolvedValue({});
  settingsRepo.set.mockReset();
  settingsRepo.set.mockResolvedValue(undefined);
  settingsRepo.setMany.mockReset();
  settingsRepo.setMany.mockResolvedValue(undefined);
  toastMock.error.mockReset();
  toastMock.success.mockReset();
});

afterEach(() => {
  cleanup();
});

function renderDialog(
  props: Partial<{
    open: boolean;
    trayAvailable: boolean;
    isDirty: boolean;
    onOpenChange: (open: boolean) => void;
  }> = {},
): { onOpenChange: (open: boolean) => void } {
  const onOpenChange = props.onOpenChange ?? vi.fn();
  render(
    <LanguageProvider>
      <CloseAppDialog
        open={props.open ?? true}
        onOpenChange={onOpenChange}
        trayAvailable={props.trayAvailable ?? true}
        isDirty={props.isDirty ?? false}
      />
    </LanguageProvider>,
  );
  return { onOpenChange };
}

/** Hakt „Nicht mehr fragen" ein. */
async function checkRemember(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  const box = screen.getByRole("checkbox");
  await user.click(box);
  expect(box).toBeChecked();
}

describe("CloseAppDialog — Angebote", () => {
  it("rendert nichts, solange open=false", () => {
    renderDialog({ open: false });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("Titel, Tray-Beschreibung und alle drei Aktionen bei verfügbarem Tray", () => {
    renderDialog({ trayAvailable: true });
    expect(screen.getByRole("heading", { name: "CactusStreamBot beenden?" })).toBeTruthy();
    expect(screen.getByText("Musik, Timer, Overlays und Verbindungen laufen im Tray weiter.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "In den Systemtray" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Vollständig beenden" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Abbrechen" })).toBeTruthy();
    expect(screen.getByRole("checkbox")).toBeTruthy();
  });

  it("trayAvailable=false blendet die Tray-Aktion aus", () => {
    renderDialog({ trayAvailable: false });
    expect(screen.queryByRole("button", { name: "In den Systemtray" })).toBeNull();
    expect(screen.getByRole("button", { name: "Vollständig beenden" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Abbrechen" })).toBeTruthy();
  });

  it("ohne Tray behauptet die Beschreibung kein Weiterlaufen im Tray", () => {
    renderDialog({ trayAvailable: false });
    expect(screen.getByText("Musik, Timer, Overlays und Verbindungen werden beendet.")).toBeTruthy();
    expect(screen.queryByText(/laufen im Tray weiter/)).toBeNull();
  });

  it("Warnt nur bei ungespeichertem Entwurf", () => {
    const { rerender } = render(
      <LanguageProvider>
        <CloseAppDialog open onOpenChange={() => undefined} trayAvailable isDirty={false} />
      </LanguageProvider>,
    );
    expect(screen.queryByText("Ungespeicherte Einstellungen gehen dabei verloren.")).toBeNull();

    rerender(
      <LanguageProvider>
        <CloseAppDialog open onOpenChange={() => undefined} trayAvailable isDirty />
      </LanguageProvider>,
    );
    expect(screen.getByText("Ungespeicherte Einstellungen gehen dabei verloren.")).toBeTruthy();
  });
});

describe("CloseAppDialog — Aktionen", () => {
  it("In den Systemtray führt app_hide aus und schließt — ohne Persistenz ohne Abhaken", async () => {
    const user = userEvent.setup();
    const { onOpenChange } = renderDialog({ trayAvailable: true });

    await user.click(screen.getByRole("button", { name: "In den Systemtray" }));
    await waitFor(() => expect(ipcMock).toHaveBeenCalledWith("app_hide"));
    expect(ipcMock).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(settingsRepo.set).not.toHaveBeenCalled();
  });

  it("Vollständig beenden führt app_quit aus", async () => {
    const user = userEvent.setup();
    const { onOpenChange } = renderDialog({ trayAvailable: true });

    await user.click(screen.getByRole("button", { name: "Vollständig beenden" }));
    await waitFor(() => expect(ipcMock).toHaveBeenCalledWith("app_quit"));
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(settingsRepo.set).not.toHaveBeenCalled();
  });

  it("Nicht mehr fragen + Tray persistiert tray (auch bei dirty Entwurf)", async () => {
    const user = userEvent.setup();
    renderDialog({ trayAvailable: true, isDirty: true });

    await checkRemember(user);
    await user.click(screen.getByRole("button", { name: "In den Systemtray" }));
    await waitFor(() => expect(settingsRepo.set).toHaveBeenCalledWith("app.closeBehavior", "tray"));
    expect(ipcMock).toHaveBeenCalledWith("app_hide");
    // Der Draft-Store darf nicht mitgeschrieben werden: nur EIN Key, via set.
    expect(settingsRepo.setMany).not.toHaveBeenCalled();
  });

  it("Nicht mehr fragen + Beenden persistiert quit", async () => {
    const user = userEvent.setup();
    renderDialog({ trayAvailable: false });

    await checkRemember(user);
    await user.click(screen.getByRole("button", { name: "Vollständig beenden" }));
    await waitFor(() => expect(settingsRepo.set).toHaveBeenCalledWith("app.closeBehavior", "quit"));
    expect(ipcMock).toHaveBeenCalledWith("app_quit");
  });

  it("Abbrechen löst keine Aktion aus und persistiert nichts", async () => {
    const user = userEvent.setup();
    const { onOpenChange } = renderDialog({ trayAvailable: true, isDirty: true });

    await checkRemember(user);
    await user.click(screen.getByRole("button", { name: "Abbrechen" }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(ipcMock).not.toHaveBeenCalled();
    expect(settingsRepo.set).not.toHaveBeenCalled();
  });

  it("IPC-Fehler bleibt sichtbar und der Dialog offen (kein stiller Misserfolg)", async () => {
    const user = userEvent.setup();
    ipcMock.mockRejectedValue(new Error("app_quit not registered"));
    const { onOpenChange } = renderDialog({ trayAvailable: true });

    await user.click(screen.getByRole("button", { name: "Vollständig beenden" }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledTimes(1));
    expect(String(toastMock.error.mock.calls[0]?.[0])).toContain("app_quit not registered");
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("Persistenzfehler hindert die gewählte Aktion nicht, ist aber sichtbar", async () => {
    const user = userEvent.setup();
    settingsRepo.set.mockRejectedValue(new Error("disk full"));
    const { onOpenChange } = renderDialog({ trayAvailable: true });

    await checkRemember(user);
    await user.click(screen.getByRole("button", { name: "In den Systemtray" }));

    await waitFor(() => expect(toastMock.error).toHaveBeenCalledTimes(1));
    expect(String(toastMock.error.mock.calls[0]?.[0])).toContain("disk full");
    await waitFor(() => expect(ipcMock).toHaveBeenCalledWith("app_hide"));
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });

  it("busy sperrt die Aktionen gegen Doppelklick", async () => {
    const user = userEvent.setup();
    let release: ((value: undefined) => void) | undefined;
    ipcMock.mockImplementation(() => new Promise<undefined>((res) => { release = res; }));
    renderDialog({ trayAvailable: true });

    const quit = screen.getByRole("button", { name: "Vollständig beenden" });
    await user.click(quit);
    await waitFor(() => expect(quit).toBeDisabled());
    expect(quit).toHaveAttribute("aria-busy", "true");
    await user.click(quit).catch(() => undefined);
    expect(ipcMock).toHaveBeenCalledTimes(1);

    release?.(undefined);
    await waitFor(() => expect(quit).not.toBeDisabled());
  });

  it("Fokus liegt beim Öffnen auf Abbrechen — Enter löst keine der beiden Aktionen aus", async () => {
    const user = userEvent.setup();
    renderDialog({ trayAvailable: true });
    expect(screen.getByRole("button", { name: "Abbrechen" })).toHaveFocus();

    await user.keyboard("{Enter}");
    expect(ipcMock).not.toHaveBeenCalled();
    expect(settingsRepo.set).not.toHaveBeenCalled();
  });
});
