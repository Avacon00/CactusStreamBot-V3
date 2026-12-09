// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { SettingsValue } from "@cactus/contracts";
import { LANG_STORAGE_KEY } from "@/i18n/app-language";
import { LanguageProvider } from "@/i18n/i18n-provider";
import en from "@/languages/en.json";
import { useSoundsStore } from "@/stores/useSoundsStore";

const { getAll, setMany } = vi.hoisted(() => ({ getAll: vi.fn(), setMany: vi.fn() }));
vi.mock("@/services/database/repositories/settings", () => ({ settingsRepo: { getAll, setMany } }));
vi.mock("@/services/database", () => ({ loyaltyRepo: {} }));

import { loyaltyService } from "@/services/community/loyalty";
import { LoyaltySection } from "./loyalty-section";

const EARNING = "community.loyalty.enabled";
const RATE = "community.loyalty.pointsPerMessage";
const SHOP = "community.loyalty.shop";
const SHOP_ENABLED = "community.loyalty.shopEnabled";
const savedReward = { id: "water-1", code: "hydrate", title: "Water break", cost: 150, enabled: true };
const chime = { id: "chime", name: "Chime", path: "/sounds/chime.wav", enabled: true, volume: 1, createdAtMs: 1 };

function show() {
  return render(<LanguageProvider><LoyaltySection /></LanguageProvider>);
}

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  localStorage.setItem(LANG_STORAGE_KEY, "en");
  useSoundsStore.setState({ items: [chime, { ...chime, id: "disabled", name: "Disabled sound", enabled: false }] });
  const storage: Record<string, SettingsValue> = { [EARNING]: false, [RATE]: 7, [SHOP]: [savedReward] };
  getAll.mockReset().mockImplementation(async () => ({ ...storage }));
  setMany.mockReset().mockImplementation(async (entries: readonly (readonly [string, SettingsValue])[]) => {
    Object.assign(storage, Object.fromEntries(entries));
  });
});

afterEach(() => {
  cleanup();
  useSoundsStore.setState({ items: [] });
  vi.unstubAllGlobals();
  localStorage.removeItem(LANG_STORAGE_KEY);
});

describe("Loyalty & Engagement settings", () => {
  it("defaults the existing shop to on and persists its switch independently of earning", async () => {
    const user = userEvent.setup();
    const view = show();
    const shop = await screen.findByRole("switch", { name: "Enable loyalty shop" });
    const earning = screen.getByRole("switch", { name: en.settings.loyalty.earning });
    expect(shop).toBeChecked();
    await user.click(earning);
    await user.click(shop);
    expect(setMany).toHaveBeenCalledExactlyOnceWith([[SHOP_ENABLED, false]]);
    expect(await loyaltyService.getConfig()).toEqual({ enabled: false, pointsPerMessage: 7 });
    expect(await loyaltyService.listShopItems()).toEqual([savedReward]);

    view.unmount();
    show();
    expect(await screen.findByRole("switch", { name: "Enable loyalty shop" })).not.toBeChecked();
    expect(await screen.findByText("!redeem hydrate")).toBeVisible();
  });

  it("loads and saves the existing Twitch chat earning configuration", async () => {
    const user = userEvent.setup();
    const view = show();
    const earning = await screen.findByRole("switch", { name: en.settings.loyalty.earning });
    const points = screen.getByRole("spinbutton", { name: en.community.loyalty.pointsPerMessage });
    expect(earning).not.toBeChecked();
    expect(points).toHaveValue(7);

    await user.click(earning);
    await user.clear(points);
    await user.type(points, "14");
    await user.click(screen.getByRole("button", { name: en.common.save }));
    expect(await loyaltyService.getConfig()).toEqual({ enabled: true, pointsPerMessage: 14 });

    view.unmount();
    show();
    expect(await screen.findByRole("switch", { name: en.settings.loyalty.earning })).toBeChecked();
    expect(screen.getByRole("spinbutton", { name: en.community.loyalty.pointsPerMessage })).toHaveValue(14);
  });

  it("persists reward changes, normalized redeem codes, and confirmed deletion", async () => {
    const user = userEvent.setup();
    show();
    const rewardSwitch = await screen.findByRole("switch", { name: savedReward.title });
    expect(rewardSwitch).toBeChecked();
    expect(screen.getByText("!redeem hydrate")).toBeVisible();
    expect(screen.getByText("150 points")).toBeVisible();

    await user.click(rewardSwitch);
    expect(await loyaltyService.listShopItems()).toEqual([{ ...savedReward, enabled: false }]);
    const code = screen.getByRole("textbox", { name: en.community.loyalty.shop.code });
    await user.type(code, "!Hydrate");
    expect(screen.getByText(en.settings.loyalty.duplicateCode)).toBeVisible();
    expect(screen.getByRole("button", { name: en.common.add })).toBeDisabled();
    await user.clear(code);
    await user.type(code, "!Stretch");
    await user.type(screen.getByRole("textbox", { name: en.community.loyalty.shop.itemTitle }), "Stretch break");
    await user.type(screen.getByRole("spinbutton", { name: en.community.loyalty.shop.cost }), "200");
    const soundPicker = screen.getByRole("combobox", { name: "Sound (optional)" });
    expect(within(soundPicker).queryByRole("option", { name: "Disabled sound" })).not.toBeInTheDocument();
    await user.selectOptions(soundPicker, "chime");
    await user.click(screen.getByRole("button", { name: en.common.add }));
    expect(await screen.findByText("!redeem stretch")).toBeVisible();
    expect(screen.getByText("Chime", { selector: "span" })).toBeVisible();

    const remove = screen.getByRole("button", { name: en.common.delete, description: savedReward.title });
    await user.click(remove);
    const dialog = screen.getByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: en.common.delete }));
    expect(await loyaltyService.listShopItems()).toEqual([
      { id: expect.any(String), code: "stretch", title: "Stretch break", cost: 200, enabled: true, soundId: "chime" },
    ]);
  });

  it("retries a failed load without showing an empty shop or saving defaults", async () => {
    getAll.mockRejectedValueOnce(new Error("database offline"));
    const user = userEvent.setup();
    show();

    expect(await screen.findByRole("alert")).toHaveTextContent(en.errors.loadFailed);
    expect(screen.queryByText(en.community.loyalty.shop.empty)).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: en.common.retry }));
    expect(await screen.findByText("!redeem hydrate")).toBeVisible();
    expect(setMany).not.toHaveBeenCalled();
  });
});
