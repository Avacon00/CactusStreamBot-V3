// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { LANG_STORAGE_KEY } from "@/i18n/app-language";
import { LanguageProvider } from "@/i18n/i18n-provider";

const { getAll, set } = vi.hoisted(() => ({ getAll: vi.fn(), set: vi.fn() }));
vi.mock("@/services/database/repositories/settings", () => ({ settingsRepo: { getAll, set } }));

import { ShortenLinksRow } from "./shorten-links-row";

function show() {
  return render(<LanguageProvider><ShortenLinksRow /></LanguageProvider>);
}

describe("ShortenLinksRow", () => {
  beforeEach(() => {
    localStorage.setItem(LANG_STORAGE_KEY, "de");
    getAll.mockReset().mockResolvedValue({});
    set.mockReset().mockResolvedValue(undefined);
  });
  afterEach(() => {
    cleanup();
    localStorage.removeItem(LANG_STORAGE_KEY);
  });

  it("is off by default, names the third party and saves the choice", async () => {
    const user = userEvent.setup();
    show();
    const toggle = await screen.findByRole("switch", { name: /Chat-Links automatisch kürzen/ });
    expect(toggle).not.toBeChecked();
    expect(screen.getByText(/is\.gd/, { selector: "p" })).toBeVisible();
    await user.click(toggle);
    expect(set).toHaveBeenCalledExactlyOnceWith("chat.shortenLinks", true);
    await vi.waitFor(() => expect(toggle).toBeChecked());
  });

  it("keeps the switch off when saving fails", async () => {
    set.mockRejectedValue(new Error("db locked"));
    const user = userEvent.setup();
    show();
    const toggle = await screen.findByRole("switch", { name: /Chat-Links automatisch kürzen/ });
    await user.click(toggle);
    await vi.waitFor(() => expect(set).toHaveBeenCalled());
    expect(toggle).not.toBeChecked();
  });

  it("shows a stored choice", async () => {
    getAll.mockResolvedValue({ "chat.shortenLinks": true });
    show();
    await vi.waitFor(() => expect(screen.getByRole("switch", { name: /Chat-Links automatisch kürzen/ })).toBeChecked());
  });
});
