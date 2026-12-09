// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { LANG_STORAGE_KEY } from "@/i18n/app-language";
import { LanguageProvider } from "@/i18n/i18n-provider";

const live = vi.hoisted(() => ({ viewerCount: null as number | null }));
vi.mock("@/stores/useLiveStreamStore", () => ({
  useLiveStreamStore: (selector: (s: typeof live) => unknown) => selector(live),
}));
vi.mock("@/hooks/use-deck", () => ({ useDeck: () => ({ status: { paired: false, connected: false } }) }));
vi.mock("./dashboard-setup-progress", () => ({ DashboardSetupProgress: () => <span>0 von 6</span> }));
vi.mock("./cactus-illustration", () => ({ CactusIllustration: () => <svg data-testid="cactus" /> }));

import { HeroCollapsedBar } from "./hero-collapsed-bar";

function show(props: Partial<React.ComponentProps<typeof HeroCollapsedBar>> = {}) {
  const onExpand = vi.fn();
  render(
    <LanguageProvider>
      <HeroCollapsedBar title="Bereit für deinen Stream" live={false} chatPerMinute={null} totals={null} onExpand={onExpand} {...props} />
    </LanguageProvider>,
  );
  return onExpand;
}

describe("HeroCollapsedBar", () => {
  beforeEach(() => {
    localStorage.setItem(LANG_STORAGE_KEY, "de");
    Object.assign(live, { viewerCount: null });
  });
  afterEach(() => {
    cleanup();
    localStorage.removeItem(LANG_STORAGE_KEY);
  });

  it("shows cactus, status, title, setup progress and dashes while nothing is known", () => {
    show();
    expect(screen.getByTestId("cactus")).toBeInTheDocument();
    expect(screen.getByText("Offline")).toBeVisible();
    expect(screen.getByText("Bereit für deinen Stream")).toBeVisible();
    expect(screen.getByText("Einrichtung")).toBeVisible();
    expect(screen.getByText("0 von 6")).toBeVisible();
    const pills = within(screen.getByTestId("hero-collapsed-pills"));
    expect(pills.getAllByText("–")).toHaveLength(4);
  });

  it("shows the real numbers as pills while live", () => {
    Object.assign(live, { viewerCount: 284 });
    show({ live: true, chatPerMinute: 36, totals: { follows: 17, subs: 3 } });
    const pills = within(screen.getByTestId("hero-collapsed-pills"));
    expect(screen.getByText("Live")).toBeVisible(); // per CSS großgeschrieben
    expect(pills.getByText("284")).toBeVisible();
    expect(pills.getByText("Zuschauer")).toBeVisible();
    expect(pills.getByText("36")).toBeVisible();
    expect(pills.getByText("Chat/Min")).toBeVisible();
    expect(pills.getByText("+17")).toBeVisible();
    expect(pills.getByText("+3")).toBeVisible();
  });

  it("shows no viewer count while offline, even if the store still has one", () => {
    Object.assign(live, { viewerCount: 284 });
    show({ live: false });
    expect(within(screen.getByTestId("hero-collapsed-pills")).queryByText("284")).not.toBeInTheDocument();
  });

  it("expands again on click", async () => {
    const onExpand = show();
    await userEvent.setup().click(screen.getByRole("button", { name: "Ausklappen" }));
    expect(onExpand).toHaveBeenCalledTimes(1);
  });
});
