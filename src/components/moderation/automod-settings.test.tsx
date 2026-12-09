// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router";
import { LanguageProvider } from "@/i18n";
import { LANG_STORAGE_KEY } from "@/i18n/app-language";
import { twitchApi, type TwitchAutoModSettings } from "@/services/twitch/api";
import { useConnectionStore } from "@/stores/useConnectionStore";
import { AutoModSettings } from "./automod-settings";

const confirmed: TwitchAutoModSettings = {
  broadcasterId: "123",
  moderatorId: "456",
  overall: null,
  categories: {
    aggression: 1, bullying: 2, disability: 3, misogyny: 4, race_ethnicity_or_religion: 4,
    sex_based_terms: 2, sexuality_sex_or_gender: 3, swearing: 0,
  },
};

function show() {
  render(<LanguageProvider><MemoryRouter><AutoModSettings /></MemoryRouter></LanguageProvider>);
}

beforeEach(() => {
  localStorage.setItem(LANG_STORAGE_KEY, "de");
  useConnectionStore.getState().resetAll();
  vi.spyOn(twitchApi, "getAutoModSettings").mockResolvedValue(confirmed);
  vi.spyOn(twitchApi, "updateAutoModSettings").mockImplementation(async (next) => next);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
});

describe("AutoMod settings controls", () => {
  it("shows no editable values while disconnected and loads Twitch values on connection", async () => {
    show();
    expect(screen.queryByRole("slider")).toBeNull();
    expect(twitchApi.getAutoModSettings).not.toHaveBeenCalled();
    act(() => useConnectionStore.getState().setTwitch("api", "connected"));
    expect(await screen.findByRole("slider", { name: "Aggression" })).toHaveValue("1");
    expect(screen.getAllByRole("slider")).toHaveLength(8);
  });

  it("commits the complete draft when the slider is released by keyboard", async () => {
    useConnectionStore.getState().setTwitch("api", "connected");
    show();
    const slider = await screen.findByRole("slider", { name: "Mobbing" });
    fireEvent.change(slider, { target: { value: "3" } });
    expect(twitchApi.updateAutoModSettings).not.toHaveBeenCalled();
    fireEvent.keyUp(slider, { key: "ArrowRight" });
    await waitFor(() => expect(twitchApi.updateAutoModSettings).toHaveBeenCalledWith({
      ...confirmed, categories: { ...confirmed.categories, bullying: 3 },
    }));
  });

  it("waits for confirmation of a mode change and retains a rejected draft for retry", async () => {
    useConnectionStore.getState().setTwitch("api", "connected");
    vi.mocked(twitchApi.updateAutoModSettings).mockRejectedValueOnce(new Error("denied by Twitch"));
    show();
    await userEvent.click(await screen.findByRole("switch", { name: "Eine gemeinsame Gesamtstufe verwenden" }));
    expect(twitchApi.updateAutoModSettings).not.toHaveBeenCalled();
    expect(screen.getAllByRole("slider")).toHaveLength(1);
    await userEvent.click(screen.getByRole("button", { name: "Speichern" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Twitch hat die AutoMod-Änderung nicht bestätigt.");
    expect(screen.getByRole("button", { name: "Speichern" })).toBeEnabled();
  });
});
