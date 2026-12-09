// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { LANG_STORAGE_KEY } from "@/i18n/app-language";
import { LanguageProvider } from "@/i18n/i18n-provider";

const { status, unlock, listStoredKeys, getAll, set } = vi.hoisted(() => ({
  status: vi.fn(), unlock: vi.fn(), listStoredKeys: vi.fn(), getAll: vi.fn(), set: vi.fn(),
}));
vi.mock("@/services/security", () => ({
  securityService: { status, unlock, listStoredKeys, lock: vi.fn(), enable: vi.fn(), disable: vi.fn(), changePassword: vi.fn(), checkLegacySecrets: vi.fn(), migrateLegacy: vi.fn() },
}));
vi.mock("@/services/database/repositories/settings", () => ({ settingsRepo: { getAll, set } }));

import { SecuritySection } from "./security-section";

function show() {
  return render(<LanguageProvider><SecuritySection /></LanguageProvider>);
}

describe("SecuritySection", () => {
  beforeEach(() => {
    localStorage.setItem(LANG_STORAGE_KEY, "de");
    listStoredKeys.mockReset().mockResolvedValue([]);
    getAll.mockReset().mockResolvedValue({});
    set.mockReset().mockResolvedValue(undefined);
    unlock.mockReset().mockResolvedValue(undefined);
    status.mockReset().mockResolvedValue({ enabled: true, locked: true, createdAt: null });
  });
  afterEach(() => {
    cleanup();
    localStorage.removeItem(LANG_STORAGE_KEY);
  });

  it("shows a prominent lock card and unlocks with Enter", async () => {
    const user = userEvent.setup();
    show();
    expect(await screen.findByText("App ist gesperrt")).toBeVisible();
    const field = screen.getByLabelText("Passwort");
    expect(field).toHaveFocus();
    await user.type(field, "geheim123{Enter}");
    expect(unlock).toHaveBeenCalledExactlyOnceWith("geheim123");
  });

  it("does not accept a new password made of spaces", async () => {
    status.mockResolvedValue({ enabled: false, locked: false, createdAt: null });
    const user = userEvent.setup();
    const { container } = show();
    await vi.waitFor(() => expect(container.querySelector("#sec-enable-pw")).not.toBeNull());
    const first = container.querySelector<HTMLInputElement>("#sec-enable-pw")!;
    const repeat = container.querySelector<HTMLInputElement>("#sec-enable-pw2")!;
    await user.type(first, " ".repeat(14));
    await user.type(repeat, " ".repeat(14));
    expect(screen.getByText("Mindestens 8 Zeichen")).toBeVisible();
    expect(screen.getByRole("button", { name: "Aktivieren" })).toBeDisabled();
  });

  it("starts on the previous fixed periods and saves a chosen retention", async () => {
    status.mockResolvedValue({ enabled: false, locked: false, createdAt: null });
    const user = userEvent.setup();
    show();
    expect(await screen.findByRole("radio", { name: "Standard" })).toBeChecked();
    await user.click(screen.getByRole("radio", { name: "90 Tage" }));
    expect(set).toHaveBeenCalledExactlyOnceWith("privacy.historyRetentionDays", 90);
    await user.click(screen.getByRole("radio", { name: "Standard" }));
    expect(set).toHaveBeenLastCalledWith("privacy.historyRetentionDays", null);
  });

  it("shows a stored retention choice after loading", async () => {
    status.mockResolvedValue({ enabled: false, locked: false, createdAt: null });
    getAll.mockResolvedValue({ "privacy.historyRetentionDays": 180 });
    show();
    await vi.waitFor(() => expect(screen.getByRole("radio", { name: "180 Tage" })).toBeChecked());
    expect(screen.getByRole("radio", { name: "Standard" })).not.toBeChecked();
  });
});
