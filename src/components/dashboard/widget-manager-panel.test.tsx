// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { LANG_STORAGE_KEY } from "@/i18n/app-language";
import { LanguageProvider } from "@/i18n/i18n-provider";
import { WIDGET_MANAGER_ORDER, WidgetManagerPanel, type WidgetManagerItem } from "./widget-manager-panel";

const items: WidgetManagerItem[] = [
  { kind: "chat", tier: "core", on: true },
  { kind: "hype-train", tier: "optional", on: false },
  { kind: "obs-stats", tier: "setup", on: false, disabledReason: "Nicht vorgesehen." },
];

function show(overrides: Partial<React.ComponentProps<typeof WidgetManagerPanel>> = {}) {
  const props = { open: true, onOpenChange: vi.fn(), items, onToggle: vi.fn(), ...overrides };
  render(<LanguageProvider><WidgetManagerPanel {...props} /></LanguageProvider>);
  return props;
}

describe("WidgetManagerPanel", () => {
  beforeEach(() => localStorage.setItem(LANG_STORAGE_KEY, "de"));
  afterEach(() => {
    cleanup();
    localStorage.removeItem(LANG_STORAGE_KEY);
  });

  it("shows title, description and one row per widget with tier, hint and id", () => {
    show();
    const dialog = screen.getByRole("dialog", { name: "Widgets verwalten" });
    expect(within(dialog).getByText("Steuere die Sichtbarkeit deiner Widgets in Echtzeit auf dem Dashboard.")).toBeVisible();
    const chat = within(dialog).getByTestId("widget-manager-chat");
    expect(within(chat).getByText("Twitch Chat")).toBeVisible();
    expect(within(chat).getByText("Kern")).toBeVisible();
    expect(within(chat).getByText("Hauptfunktion im Stream-Alltag.")).toBeVisible();
    expect(within(chat).getByText("Widget-ID: chat")).toBeVisible();
    expect(within(dialog).getByText("Optional")).toBeVisible();
    expect(within(dialog).getByText("Nach Einrichtung oder bei Bedarf aktivieren.")).toBeVisible();
    expect(within(dialog).getByText("Setup")).toBeVisible();
  });

  it("reflects the state in the switches and reports a toggle with the opposite value", async () => {
    const { onToggle } = show();
    const user = userEvent.setup();
    const on = screen.getByRole("switch", { name: "Twitch Chat: Aktiviert" });
    const off = screen.getByRole("switch", { name: "Hype Train Tracker: Deaktiviert" });
    expect(on).toBeChecked();
    expect(off).not.toBeChecked();
    await user.click(on);
    expect(onToggle).toHaveBeenLastCalledWith("chat", false);
    await user.click(off);
    expect(onToggle).toHaveBeenLastCalledWith("hype-train", true);
  });

  it("locks a switch with a reason and says why", async () => {
    const { onToggle } = show();
    const user = userEvent.setup();
    const locked = screen.getByRole("switch", { name: "OBS Stream-Statistik: Deaktiviert" });
    expect(locked).toBeDisabled();
    expect(screen.getByText("Nicht vorgesehen.")).toBeVisible();
    await user.click(locked);
    expect(onToggle).not.toHaveBeenCalled();
  });

  it("closes with the close button and with Escape, and shows an optional footnote", async () => {
    const { onOpenChange } = show({ footnote: "Gilt bis zum Wechsel." });
    const user = userEvent.setup();
    expect(screen.getByText("Gilt bis zum Wechsel.")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Schließen" }));
    expect(onOpenChange).toHaveBeenLastCalledWith(false);
    await user.keyboard("{Escape}");
    expect(onOpenChange).toHaveBeenCalledTimes(2);
  });

  it("renders nothing while closed", () => {
    show({ open: false });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("lists the thirteen prototype widgets first, in prototype order", () => {
    expect(WIDGET_MANAGER_ORDER.slice(0, 13).map((entry) => entry.kind)).toEqual([
      "chat", "activity-feed", "hype-train", "song-queue", "connection-status", "soundboard-quick", "stream-info",
      "obs-stats", "system-load", "session-kpi", "chat-moderation", "automod-queue", "shoutout-raid",
    ]);
  });
});
