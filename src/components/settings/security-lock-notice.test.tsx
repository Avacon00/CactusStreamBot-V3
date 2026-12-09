// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { LANG_STORAGE_KEY } from "@/i18n/app-language";
import { LanguageProvider } from "@/i18n/i18n-provider";

const { status, getAll, set } = vi.hoisted(() => ({ status: vi.fn(), getAll: vi.fn(), set: vi.fn() }));
vi.mock("@/services/security", () => ({ securityService: { status } }));
vi.mock("@/services/database/repositories/settings", () => ({ settingsRepo: { getAll, set } }));

import { SecurityLockNotice } from "./security-lock-notice";

function show(): void {
  render(
    <LanguageProvider>
      <MemoryRouter>
        <SecurityLockNotice />
      </MemoryRouter>
    </LanguageProvider>,
  );
}

beforeEach(() => {
  localStorage.setItem(LANG_STORAGE_KEY, "de");
  status.mockReset();
  getAll.mockReset().mockResolvedValue({});
  set.mockReset().mockResolvedValue(undefined);
});
afterEach(() => {
  cleanup();
  localStorage.removeItem(LANG_STORAGE_KEY);
});

describe("SecurityLockNotice", () => {
  it("weist auf die gesperrte App hin und verlinkt zum Entsperren", async () => {
    status.mockResolvedValue({ enabled: true, locked: true });
    show();
    expect(await screen.findByText(/Die App ist gesperrt/)).toBeVisible();
    expect(screen.getByRole("link", { name: "Jetzt entsperren" })).toHaveAttribute("href", "/settings/security");
  });

  it("bleibt unsichtbar, wenn die Sicherheit aus oder entsperrt ist oder die Abfrage fehlschlägt", async () => {
    status.mockResolvedValue({ enabled: true, locked: false });
    show();
    await waitFor(() => expect(status).toHaveBeenCalled());
    expect(screen.queryByTestId("security-lock-notice")).toBeNull();
    cleanup();
    status.mockRejectedValue(new Error("x"));
    show();
    await waitFor(() => expect(status).toHaveBeenCalledTimes(2));
    expect(screen.queryByTestId("security-lock-notice")).toBeNull();
  });

  it("warnt ohne App-Passwort vor unverschlüsselten Zugangsdaten, bis das bestätigt wurde", async () => {
    status.mockResolvedValue({ enabled: false, locked: false });
    show();
    expect(await screen.findByTestId("security-plaintext-notice")).toBeVisible();
    expect(screen.getByRole("link", { name: "App-Sicherheit aktivieren" })).toHaveAttribute("href", "/settings/security");

    fireEvent.click(screen.getByRole("button", { name: "Verstanden" }));
    await waitFor(() => expect(screen.queryByTestId("security-plaintext-notice")).toBeNull());
    expect(set).toHaveBeenCalledExactlyOnceWith("security.plaintextAcknowledged", true);
  });

  it("zeigt den Klartext-Hinweis nicht, wenn er bestätigt wurde, die Sicherheit aktiv ist oder die Einstellung unlesbar ist", async () => {
    status.mockResolvedValue({ enabled: false, locked: false });
    getAll.mockResolvedValue({ "security.plaintextAcknowledged": true });
    show();
    await waitFor(() => expect(getAll).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId("security-plaintext-notice")).toBeNull();
    cleanup();

    getAll.mockResolvedValue({});
    status.mockResolvedValue({ enabled: true, locked: false });
    show();
    await waitFor(() => expect(status).toHaveBeenCalledTimes(2));
    expect(screen.queryByTestId("security-plaintext-notice")).toBeNull();
    cleanup();

    status.mockResolvedValue({ enabled: false, locked: false });
    getAll.mockRejectedValue(new Error("db"));
    show();
    await waitFor(() => expect(status).toHaveBeenCalledTimes(3));
    expect(screen.queryByTestId("security-plaintext-notice")).toBeNull();
  });
});
