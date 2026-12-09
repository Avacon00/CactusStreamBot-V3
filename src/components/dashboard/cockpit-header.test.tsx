// @vitest-environment jsdom

import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { LANG_STORAGE_KEY } from "@/i18n/app-language";
import { LanguageProvider } from "@/i18n/i18n-provider";
import { useConnectionStore } from "@/stores/useConnectionStore";
import { useLiveStreamStore } from "@/stores/useLiveStreamStore";
import { useOverlayStore } from "@/stores/useOverlayStore";
import { useTwitchModerationStore } from "@/stores/useTwitchModerationStore";

vi.mock("@/services/twitch/api", () => ({
  twitchApi: {
    getStreamInfo: vi.fn(),
    getChannelInfo: vi
      .fn()
      .mockResolvedValue({ title: "", gameId: "", gameName: "" }),
    getCategories: vi.fn().mockResolvedValue([]),
    updateChannelInfo: vi.fn(),
    getShieldModeStatus: vi.fn(),
    setShieldModeStatus: vi.fn(),
    listAutoModHeld: vi.fn(),
    manageAutoModHeld: vi.fn(),
    listUnbanRequests: vi.fn(),
    resolveUnbanRequest: vi.fn(),
  },
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

import { CockpitHeader, type CockpitHeaderProps } from "./cockpit-header";

function defaultProps(
  over: Partial<CockpitHeaderProps> = {},
): CockpitHeaderProps {
  return {
    mode: "default",
    onModeChange: vi.fn(),
    editing: false,
    saving: false,
    dragging: false,
    editDisabled: false,
    onStartEdit: vi.fn(),
    editButtonRef: React.createRef<HTMLButtonElement>(),
    availableWidgets: [{ kind: "alerts-preview" }],
    onAddWidget: vi.fn(),
    onSaveLayout: vi.fn(),
    saveDisabled: true,
    onCancelEdit: vi.fn(),
    onResetLayout: vi.fn(),
    ...over,
  };
}

function renderHeader(over: Partial<CockpitHeaderProps> = {}) {
  return render(
    <LanguageProvider>
      <MemoryRouter>
        <CockpitHeader {...defaultProps(over)} />
      </MemoryRouter>
    </LanguageProvider>,
  );
}

beforeEach(() => {
  localStorage.setItem(LANG_STORAGE_KEY, "de");
  useConnectionStore.getState().resetAll();
  useLiveStreamStore.getState().reset();
  useOverlayStore.setState({ gateway: null, pairings: [] });
  useTwitchModerationStore.setState({ shieldActive: null });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("CockpitHeader (§07/§08)", () => {
  it("zeigt im getrennten Zustand den Offline-Hero und leere Kennzahlen", () => {
    renderHeader();

    expect(screen.getByText("Offline")).toBeVisible();
    expect(screen.getByText("Stream vorbereiten")).toBeVisible();
    expect(screen.getByRole("link", { name: "Twitch einrichten" })).toHaveAttribute("href", "/settings/accounts");
    expect(screen.getByText("Ansicht: Standard")).toBeVisible();
    expect(screen.getByText("Verlauf während eines Livestreams")).toBeVisible();
    expect(screen.queryByRole("img", { name: /Zuschauerverlauf/ })).toBeNull();
  });

  it("zeigt die OBS-Einrichtung als nächsten Schritt, solange nur Twitch verbunden ist", () => {
    useConnectionStore.getState().setTwitch("chat", "connected");
    useConnectionStore.getState().setTwitch("api", "connected");
    useConnectionStore.getState().setTwitch("events", "connected");
    renderHeader();
    expect(screen.getByRole("link", { name: "OBS einrichten" })).toHaveAttribute("href", "/settings/obs");
    act(() => useConnectionStore.getState().setObs("connected"));
    expect(screen.getByText("Bereit für deinen Stream")).toBeVisible();
    expect(screen.queryByRole("link", { name: "OBS einrichten" })).not.toBeInTheDocument();
  });

  it("shows viewer history loading and storage failure with no chart", () => {
    useLiveStreamStore.setState({ loading: true });
    renderHeader();
    expect(screen.getByText("Zuschauerdaten werden geladen …")).toBeVisible();
    expect(screen.queryByRole("img", { name: /Zuschauerverlauf/ })).toBeNull();

    act(() => useLiveStreamStore.setState({ loading: false, viewerHistoryError: true }));
    expect(screen.getByText("Zuschauerverlauf konnte nicht gespeichert oder geladen werden.")).toBeVisible();
    expect(screen.queryByRole("img", { name: /Zuschauerverlauf/ })).toBeNull();

    act(() => useLiveStreamStore.setState({ viewerHistoryError: false, live: true }));
    expect(screen.getByText("Keine Zuschauer-Messwerte in der letzten Stunde.")).toBeVisible();
    expect(screen.queryByRole("img", { name: /Zuschauerverlauf/ })).toBeNull();
  });

  it("draws only real in-window observations at their own timestamps, including zero", () => {
    const now = Date.now();
    useLiveStreamStore.setState({
      live: true,
      viewerHistory: [
        { streamId: "a", observedAtMs: now - 3_600_001, viewerCount: 800 },
        { streamId: "a", observedAtMs: now - 1_800_000, viewerCount: 0 },
        { streamId: "a", observedAtMs: now, viewerCount: 16 },
      ],
    });
    renderHeader();
    const chart = screen.getByRole("img", { name: /Zuschauerverlauf der letzten Stunde.*16/ });
    const bars = chart.querySelectorAll("rect");
    expect(bars).toHaveLength(2);
    expect(bars[0]?.querySelector("title")).toHaveTextContent(/^0\b/);
    expect(bars[1]?.querySelector("title")).toHaveTextContent(/^16\b/);
    expect(Number(bars[1]?.getAttribute("x")) - Number(bars[0]?.getAttribute("x"))).toBeCloseTo(118.6, 0);
  });

  it("ages out the current count and then the last plotted sample while a request hangs", async () => {
    vi.useFakeTimers();
    const now = Date.now();
    useLiveStreamStore.setState({
      live: true,
      viewerCount: 81,
      viewerObservedAtMs: now,
      viewerHistory: [{ streamId: "a", observedAtMs: now, viewerCount: 81 }],
      loading: true,
    });
    renderHeader();
    expect(screen.getByText("81", { selector: "span" })).toBeVisible();

    await act(async () => { await vi.advanceTimersByTimeAsync(35_000); });
    expect(screen.queryByText("81", { selector: "span" })).toBeNull();
    expect(screen.getByRole("img", { name: /Zuschauerverlauf.*81/ })).toBeInTheDocument();

    await act(async () => { await vi.advanceTimersByTimeAsync(3_570_000); });
    expect(screen.queryByRole("img", { name: /Zuschauerverlauf/ })).toBeNull();
  });

  it("zeigt Live-Telemetrie: Zuschauer, mitlaufende Laufzeit und läuft rund", async () => {
    vi.useFakeTimers();
    const start = Date.now() - 3_661_000; // 01:01:01
    useLiveStreamStore.getState().applyStreamInfo({
      live: true,
      startedAtMs: start,
      title: "Wir bauen ein Cockpit!",
      gameName: "Software and Game Development",
      viewerCount: 142,
    });
    useConnectionStore.getState().setTwitch("chat", "connected");
    useConnectionStore.getState().setTwitch("api", "connected");
    useConnectionStore.getState().setTwitch("events", "connected");
    useConnectionStore.getState().setObs("connected");

    renderHeader();

    expect(screen.getByText("Dein Stream läuft rund!")).toBeVisible();
    expect(screen.getByText("142")).toBeVisible();
    expect(screen.getByText(/Seit 01:01:01 live/)).toBeVisible();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(screen.getByText(/Seit 01:01:02 live/)).toBeVisible();
  });

  it("zeigt aktive Shield-Mode-Warnung im Header und schaltet ihn per 1-Klick aus", async () => {
    const toggleShieldMode = vi.fn().mockResolvedValue(undefined);
    useConnectionStore.getState().setTwitch("api", "connected");
    useTwitchModerationStore.setState({ shieldActive: true, toggleShieldMode });

    renderHeader();
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "Shield-Mode aktiv" }));
    expect(toggleShieldMode).toHaveBeenCalledWith(false);
  });

  it("zeigt im Bearbeitungsmodus Reset-, Speichern- und Abbrechen-Steuerung", async () => {
    const onResetLayout = vi.fn();
    const onSaveLayout = vi.fn();
    const onCancelEdit = vi.fn();
    renderHeader({
      editing: true,
      saveDisabled: false,
      onResetLayout,
      onSaveLayout,
      onCancelEdit,
    });
    const user = userEvent.setup();

    await user.click(
      screen.getByRole("button", { name: "Standardlayout wiederherstellen" }),
    );
    await user.click(screen.getByRole("button", { name: "Speichern" }));
    await user.click(screen.getByRole("button", { name: "Abbrechen" }));

    expect(onResetLayout).toHaveBeenCalledTimes(1);
    expect(onSaveLayout).toHaveBeenCalledTimes(1);
    expect(onCancelEdit).toHaveBeenCalledTimes(1);
  });
});
