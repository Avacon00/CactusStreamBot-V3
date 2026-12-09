// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import type { Sound } from "@cactus/contracts";
import { LANG_STORAGE_KEY } from "@/i18n/app-language";
import { LanguageProvider } from "@/i18n/i18n-provider";
import { useSoundsStore } from "@/stores/useSoundsStore";

const { probeAudio } = vi.hoisted(() => ({
  probeAudio: vi.fn(() => Promise.resolve({ durationMs: null as number | null, unreadable: false })),
}));
vi.mock("@/services/soundboard", () => ({
  soundboardService: {
    pathExists: () => Promise.resolve(true),
    probeAudio,
    probeDurationMs: () => Promise.resolve(null),
    play: vi.fn(),
    stopAll: vi.fn(),
    importSelectedFile: vi.fn(),
    pickSoundFile: () => Promise.resolve("/tmp/kaputt.mp3"),
  },
}));
vi.mock("@/services/twitch/api", () => ({ twitchApi: { listCustomRewards: () => Promise.resolve([]) } }));

class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}
vi.stubGlobal("ResizeObserver", ResizeObserverStub);

import { toast } from "@/components/ui/toast";
import SoundboardPage from "./SoundboardPage";

const sound = (id: string, name: string, category: string): Sound => ({
  id,
  name,
  path: `/s/${id}.mp3`,
  volume: 0.8,
  enabled: true,
  category,
  createdAtMs: 1,
});

beforeEach(() => {
  localStorage.setItem(LANG_STORAGE_KEY, "de");
  useSoundsStore.setState({
    items: [sound("a", "Airhorn", "Meme"), sound("b", "Neuer Follower", "Alert"), sound("c", "Ohne", "")],
    rewardMappings: [],
    loading: false,
    error: null,
    load: () => Promise.resolve(),
  });
});
afterEach(() => {
  cleanup();
  localStorage.removeItem(LANG_STORAGE_KEY);
});

describe("SoundboardPage — Kategorien", () => {
  it("zeigt Kategorie-Filter und blendet beim Filtern andere Sounds aus", async () => {
    render(
      <LanguageProvider>
        <MemoryRouter>
          <SoundboardPage />
        </MemoryRouter>
      </LanguageProvider>,
    );
    const filter = await screen.findByRole("group", { name: "Sounds nach Kategorie filtern" });
    expect(within(filter).getAllByRole("button").map((b) => b.textContent)).toEqual(["Alle", "Meme", "Alert", "Game"]);
    expect(screen.getByRole("button", { name: "„Airhorn“ abspielen" })).toBeVisible();
    expect(screen.getByRole("button", { name: "„Ohne“ abspielen" })).toBeVisible();

    await userEvent.click(within(filter).getByRole("button", { name: "Meme" }));
    expect(screen.getByRole("button", { name: "„Airhorn“ abspielen" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "„Neuer Follower“ abspielen" })).toBeNull();
    expect(screen.queryByRole("button", { name: "„Ohne“ abspielen" })).toBeNull();

    await userEvent.click(within(filter).getByRole("button", { name: "Alle" }));
    expect(screen.getByRole("button", { name: "„Neuer Follower“ abspielen" })).toBeVisible();
  });
});

describe("SoundboardPage — kaputte Dateien", () => {
  it("speichert, sagt aber sofort, dass sich die Datei nicht abspielen lässt", async () => {
    const warning = vi.spyOn(toast, "warning");
    const createSound = vi.fn(() => Promise.resolve(true));
    useSoundsStore.setState({ createSound });
    probeAudio.mockResolvedValueOnce({ durationMs: null, unreadable: true });
    const user = userEvent.setup();
    render(
      <LanguageProvider>
        <MemoryRouter>
          <SoundboardPage />
        </MemoryRouter>
      </LanguageProvider>,
    );
    await user.click(screen.getByRole("button", { name: "Sound hinzufügen" }));
    await user.click(await screen.findByRole("button", { name: "Durchsuchen …" }));
    await user.click(screen.getByRole("button", { name: "Sound registrieren" }));
    await vi.waitFor(() => expect(warning).toHaveBeenCalledWith("„kaputt“ lässt sich nicht abspielen. Die Datei ist vielleicht beschädigt."));
    expect(createSound).toHaveBeenCalledOnce();
  });
});
