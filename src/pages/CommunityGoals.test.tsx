// @vitest-environment jsdom
/** Ziele-Bereich: Anzeige zieht Ereignisse nach, Knöpfe setzen auf dem gespeicherten Stand auf. */
import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SettingsValue } from "@cactus/contracts";
import { LANG_STORAGE_KEY } from "@/i18n/app-language";
import { LanguageProvider } from "@/i18n";
import { useCommunityStore } from "@/stores/useCommunityStore";
import { goalsService } from "@/services/community/goals";
import CommunityPage from "./CommunityPage";

const store = vi.hoisted(() => ({ data: {} as Record<string, SettingsValue> }));
vi.mock("@/services/database/repositories/settings", () => ({
  settingsRepo: {
    getAll: vi.fn(async () => ({ ...store.data })),
    setMany: vi.fn(async (entries: ReadonlyArray<readonly [string, SettingsValue]>) => {
      for (const [key, value] of entries) store.data[key] = value;
    }),
  },
}));
vi.mock("@/services/twitch/scopes", () => ({ missingScopes: vi.fn(async () => []) }));

const initial = useCommunityStore.getInitialState();

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  localStorage.setItem(LANG_STORAGE_KEY, "en");
  store.data = {};
  useCommunityStore.setState({ ...initial, loadAll: async () => undefined }, true);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.removeItem(LANG_STORAGE_KEY);
});

it("zeigt neue Follows an und zählt +1 darauf auf", async () => {
  await goalsService.saveGoals([{ id: "f", label: "Follower", current: 10, target: 50 }]);
  const user = userEvent.setup();
  render(<LanguageProvider><CommunityPage /></LanguageProvider>);
  await user.click(screen.getByRole("button", { name: /goals/i }));
  expect(await screen.findByText(/10 \/ 50/)).toBeInTheDocument();

  await act(async () => {
    await goalsService.applyTwitchEvent({
      eventId: "e", subscriptionType: "channel.follow", atMs: 1, userId: "u", userName: "u",
    });
  });
  expect(await screen.findByText(/11 \/ 50/)).toBeInTheDocument();

  await user.click(screen.getByRole("button", { name: "+1" }));
  expect(await screen.findByText(/12 \/ 50/)).toBeInTheDocument();
});
