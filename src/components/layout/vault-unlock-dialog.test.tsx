// @vitest-environment jsdom
/**
 * VaultUnlockDialog: Beim Start mit gesperrtem Tresor fragt die App nach dem Passwort,
 * statt still ohne Twitch-Verbindung zu laufen. „Später“ schließt, ohne zu entsperren.
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { LANG_STORAGE_KEY } from "@/i18n/app-language";
import { LanguageProvider } from "@/i18n/i18n-provider";

const security = vi.hoisted(() => ({
  status: vi.fn(),
  unlock: vi.fn(),
  onAvailable: vi.fn(() => () => undefined),
}));
vi.mock("@/services/security", () => ({ securityService: security }));

import { VaultUnlockDialog } from "./vault-unlock-dialog";

beforeAll(() => {
  const w = window as unknown as Record<string, unknown>;
  w.ResizeObserver ??= class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  };
  w.PointerEvent ??= class PointerEvent extends MouseEvent {};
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
  vi.clearAllMocks();
  localStorage.setItem(LANG_STORAGE_KEY, "de");
});
afterEach(cleanup);

function renderDialog(enabled = true) {
  return render(
    <LanguageProvider>
      <VaultUnlockDialog enabled={enabled} />
    </LanguageProvider>,
  );
}

describe("VaultUnlockDialog", () => {
  it("fragt erneut, wenn die erste Statusabfrage scheitert", async () => {
    security.status
      .mockRejectedValueOnce(new Error("temporary"))
      .mockResolvedValue({ enabled: true, locked: true });
    renderDialog();
    expect(await screen.findByRole("dialog", {}, { timeout: 3000 })).toBeInTheDocument();
    expect(security.status).toHaveBeenCalledTimes(2);
  });

  it("fragt beim Start mit gesperrtem Tresor nach dem Passwort und schließt nach dem Entsperren", async () => {
    security.status.mockResolvedValue({ enabled: true, locked: true });
    security.unlock.mockResolvedValue({ enabled: true, locked: false });
    const user = userEvent.setup();
    renderDialog();

    expect(await screen.findByRole("dialog", { name: "App entsperren" })).toBeVisible();
    await user.type(screen.getByLabelText("Passwort"), "geheim-123");
    await user.click(screen.getByRole("button", { name: "Entsperren" }));

    expect(security.unlock).toHaveBeenCalledWith("geheim-123");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("zeigt bei falschem Passwort einen Fehler und bleibt offen", async () => {
    security.status.mockResolvedValue({ enabled: true, locked: true });
    security.unlock.mockRejectedValue(new Error("wrong-password"));
    const user = userEvent.setup();
    renderDialog();

    await user.type(await screen.findByLabelText("Passwort"), "falsch");
    await user.click(screen.getByRole("button", { name: "Entsperren" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Falsches Passwort");
    expect(screen.getByRole("dialog")).toBeVisible();
  });

  it("schließt mit „Später“, ohne zu entsperren", async () => {
    security.status.mockResolvedValue({ enabled: true, locked: true });
    const user = userEvent.setup();
    renderDialog();

    await user.click(await screen.findByRole("button", { name: "Später" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(security.unlock).not.toHaveBeenCalled();
  });

  it("fragt nicht, wenn der Tresor offen, die Sicherheit aus oder der Dialog nicht freigegeben ist", async () => {
    security.status.mockResolvedValue({ enabled: true, locked: false });
    const { unmount } = renderDialog();
    await waitFor(() => expect(security.status).toHaveBeenCalled());
    expect(screen.queryByRole("dialog")).toBeNull();
    unmount();

    security.status.mockClear();
    renderDialog(false);
    expect(security.status).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
