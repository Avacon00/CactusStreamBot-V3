// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { LANG_STORAGE_KEY } from "@/i18n/app-language";
import { LanguageProvider } from "@/i18n/i18n-provider";

const { getAll, set } = vi.hoisted(() => ({ getAll: vi.fn(), set: vi.fn() }));
vi.mock("@/services/database/repositories/settings", () => ({ settingsRepo: { getAll, set } }));

import { SettingSwitchRow } from "./setting-switch-row";

function show() {
  return render(
    <LanguageProvider>
      <SettingSwitchRow settingKey="obs.saveReplayOnClip" id="row" label="Lokale Clips" hint="Ein Hinweis" />
    </LanguageProvider>,
  );
}

describe("SettingSwitchRow", () => {
  beforeEach(() => {
    localStorage.setItem(LANG_STORAGE_KEY, "de");
    getAll.mockReset().mockResolvedValue({});
    set.mockReset().mockResolvedValue(undefined);
  });
  afterEach(() => {
    cleanup();
    localStorage.removeItem(LANG_STORAGE_KEY);
  });

  it("starts off, shows the hint and writes exactly its own key", async () => {
    const user = userEvent.setup();
    show();
    const toggle = await screen.findByRole("switch", { name: "Lokale Clips" });
    expect(toggle).not.toBeChecked();
    expect(screen.getByText("Ein Hinweis")).toBeVisible();
    await user.click(toggle);
    expect(set).toHaveBeenCalledExactlyOnceWith("obs.saveReplayOnClip", true);
    await vi.waitFor(() => expect(toggle).toBeChecked());
  });

  it("shows a stored value and keeps the old state when saving fails", async () => {
    getAll.mockResolvedValue({ "obs.saveReplayOnClip": true });
    set.mockRejectedValue(new Error("db locked"));
    const user = userEvent.setup();
    show();
    const toggle = await screen.findByRole("switch", { name: "Lokale Clips" });
    await vi.waitFor(() => expect(toggle).toBeChecked());
    await user.click(toggle);
    await vi.waitFor(() => expect(set).toHaveBeenCalled());
    expect(toggle).toBeChecked();
  });
});
