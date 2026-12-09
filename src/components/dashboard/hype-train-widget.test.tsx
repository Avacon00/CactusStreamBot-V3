// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { LANG_STORAGE_KEY } from "@/i18n/app-language";
import { LanguageProvider } from "@/i18n/i18n-provider";
import { useHypeTrainStore } from "@/stores/useHypeTrainStore";
import { HypeTrainWidget } from "./hype-train-widget";

const { playHypeTrainSound } = vi.hoisted(() => ({ playHypeTrainSound: vi.fn() }));
vi.mock("@/services/hype-train-sound", () => ({ playHypeTrainSound }));

const base = { eventId: "e", atMs: 1, level: 2, total: 600, goal: 1000 };

beforeEach(() => {
  localStorage.setItem(LANG_STORAGE_KEY, "de");
  useHypeTrainStore.getState().reset();
  playHypeTrainSound.mockClear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  localStorage.removeItem(LANG_STORAGE_KEY);
});

describe("HypeTrainWidget", () => {
  it("spielt je ein Zuggeräusch beim Ein- und Ausfahren, auch bei mehreren Fortschrittsmeldungen", () => {
    render(<LanguageProvider><HypeTrainWidget /></LanguageProvider>);
    act(() => useHypeTrainStore.getState().onEvent({ ...base, subscriptionType: "channel.hype_train.begin" }));
    act(() => useHypeTrainStore.getState().onEvent({ ...base, subscriptionType: "channel.hype_train.progress" }));
    act(() => useHypeTrainStore.getState().onEvent({ ...base, subscriptionType: "channel.hype_train.end" }));
    act(() => useHypeTrainStore.getState().onEvent({ ...base, subscriptionType: "channel.hype_train.end" }));
    expect(playHypeTrainSound.mock.calls).toEqual([["arrival"], ["departure"]]);
  });

  it("zeigt ohne Hype Train einen ehrlichen Leerzustand", () => {
    render(
      <LanguageProvider>
        <HypeTrainWidget />
      </LanguageProvider>,
    );
    expect(screen.getByText("Gerade läuft kein Hype Train.")).toBeVisible();
  });

  it("zeigt Level und Prozent aus den EventSub-Werten und blendet nach dem Ende aus", () => {
    render(
      <LanguageProvider>
        <HypeTrainWidget />
      </LanguageProvider>,
    );
    act(() =>
      useHypeTrainStore
        .getState()
        .onEvent({ ...base, subscriptionType: "channel.hype_train.progress" }),
    );
    expect(screen.getByText("Level 2")).toBeVisible();
    expect(screen.getByText("60 % bis Level 3")).toBeVisible();
    act(() =>
      useHypeTrainStore
        .getState()
        .onEvent({ ...base, subscriptionType: "channel.hype_train.end" }),
    );
    expect(screen.queryByTestId("hype-active")).toBeNull();
  });

  it("zeigt die Restzeit aus expires_at und lässt sie ohne Ablaufzeit weg", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-20T19:56:00Z"));
    render(
      <LanguageProvider>
        <HypeTrainWidget />
      </LanguageProvider>,
    );
    act(() =>
      useHypeTrainStore.getState().onEvent({
        ...base,
        subscriptionType: "channel.hype_train.progress",
        expiresAtMs: Date.parse("2026-11-20T19:59:42Z"),
      }),
    );
    expect(screen.getByTestId("hype-remaining")).toHaveTextContent("noch 3:42 Min");
    act(() => vi.advanceTimersByTime(2000));
    expect(screen.getByTestId("hype-remaining")).toHaveTextContent("noch 3:40 Min");
    act(() =>
      useHypeTrainStore.getState().onEvent({ ...base, subscriptionType: "channel.hype_train.progress" }),
    );
    expect(screen.queryByTestId("hype-remaining")).toBeNull();
    vi.useRealTimers();
  });

  it("feiert jedes volle Level einmal, auch wenn Twitch direkt das nächste Level meldet", () => {
    vi.useFakeTimers();
    render(<LanguageProvider><HypeTrainWidget /></LanguageProvider>);
    const progress = (level: number, total: number) => act(() =>
      useHypeTrainStore.getState().onEvent({ ...base, level, total, subscriptionType: "channel.hype_train.progress" }),
    );

    progress(1, 996);
    expect(screen.queryByTestId("hype-confetti")).toBeNull();
    progress(1, 1000);
    const firstBurst = screen.getByTestId("hype-confetti");

    progress(2, 100);
    expect(screen.getByTestId("hype-confetti")).toBe(firstBurst);
    act(() => vi.advanceTimersByTime(1000));
    expect(screen.queryByTestId("hype-confetti")).toBeNull();

    progress(3, 100);
    expect(screen.getByTestId("hype-confetti")).toBeInTheDocument();
    act(() => useHypeTrainStore.getState().reset());
    expect(screen.queryByTestId("hype-confetti")).toBeNull();

    progress(1, 1000);
    expect(screen.getByTestId("hype-confetti")).toBeInTheDocument();
  });

  it("hält den Zug nach dem Ende für die Ausfahrt sichtbar und räumt ihn danach auf", () => {
    vi.useFakeTimers();
    render(<LanguageProvider><HypeTrainWidget /></LanguageProvider>);
    const begin = () => act(() => useHypeTrainStore.getState().onEvent({ ...base, subscriptionType: "channel.hype_train.begin" }));
    const end = () => act(() => useHypeTrainStore.getState().onEvent({ ...base, subscriptionType: "channel.hype_train.end" }));

    expect(screen.queryByTestId("hype-train-scene")).toBeNull();
    begin();
    const scene = screen.getByTestId("hype-train-scene");
    expect(scene).toHaveAttribute("data-departing", "false");

    end();
    expect(scene).toHaveAttribute("data-departing", "true");
    expect(screen.getByText("Gerade läuft kein Hype Train.")).toBeVisible();
    expect(screen.queryByTestId("hype-active")).toBeNull();

    begin();
    act(() => vi.advanceTimersByTime(1000));
    expect(scene).toHaveAttribute("data-departing", "false");
    expect(scene).toBeVisible();

    end();
    act(() => vi.advanceTimersByTime(1000));
    expect(screen.queryByTestId("hype-train-scene")).toBeNull();
  });
});
