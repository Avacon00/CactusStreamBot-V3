// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DEFAULT_APPEARANCE, DEFAULT_AUDIO } from "@cactus/contracts";
import { useSettingsStore } from "@/stores/useSettingsStore";
import { CactusIllustration } from "./cactus-illustration";

const settings = { appearance: DEFAULT_APPEARANCE, audio: DEFAULT_AUDIO, dashboard: { layout: [] } };

function show() {
  function Hero() {
    const ref = useRef<HTMLElement>(null);
    return <section ref={ref}><CactusIllustration trackingAreaRef={ref} /></section>;
  }
  const { container } = render(<Hero />);
  const art = container.querySelector("svg")!;
  return { art, area: container.querySelector("section")!, pupil: art.querySelector<SVGElement>(".cactus-pupil")! };
}

function pointer(target: Element, type: string, properties: { pointerType: string; clientX?: number; clientY?: number }) {
  fireEvent(target, Object.assign(new Event(type), properties));
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  vi.spyOn(SVGElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(10, 20, 120, 130));
  vi.stubGlobal("matchMedia", vi.fn((media: string) => ({
    matches: media === "(any-pointer: fine)",
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  })));
  useSettingsStore.setState({ settings, draft: settings });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  useSettingsStore.setState({ settings: null, draft: null });
});

it("begrenzt den Blick und zentriert ihn beim Verlassen des Dashboard-Kopfs", () => {
  const { area, pupil } = show();
  pointer(area, "pointermove", { pointerType: "mouse", clientX: 800, clientY: 815 });
  act(() => vi.advanceTimersToNextFrame());
  const offsets = pupil.style.transform.match(/-?\d+(?:\.\d+)?/g)?.map(Number) ?? [];
  expect(offsets[0]).toBeGreaterThan(0);
  expect(offsets[1]).toBeGreaterThan(0);
  expect(Math.hypot(...offsets)).toBeLessThanOrEqual(2.5);
  pointer(area, "pointerleave", { pointerType: "mouse" });
  expect(pupil.style.transform).toBe("");
});

it("zwinkert nach kurzem Hover und stoppt bei reduzierter Bewegung", () => {
  const { art } = show();
  pointer(art, "pointerenter", { pointerType: "mouse" });
  act(() => vi.advanceTimersByTime(650));
  expect(art.dataset.cactusBlink).toBe("wink");
  act(() => useSettingsStore.getState().updateAppearance({ reducedMotion: true }));
  expect(art.dataset.cactusBlink).toBeUndefined();
  pointer(art, "pointerenter", { pointerType: "mouse" });
  act(() => vi.advanceTimersByTime(15_000));
  expect(art.dataset.cactusBlink).toBeUndefined();
});

it("ignoriert Touch und pausiert das Blinzeln, wenn das Fenster den Fokus verliert", () => {
  vi.spyOn(Math, "random").mockReturnValue(0);
  const { area, art, pupil } = show();
  pointer(area, "pointermove", { pointerType: "touch", clientX: 800, clientY: 815 });
  act(() => vi.advanceTimersToNextFrame());
  expect(pupil.style.transform).toBe("");

  fireEvent.blur(window);
  act(() => vi.advanceTimersByTime(8_000));
  expect(art.dataset.cactusBlink).toBeUndefined();

  fireEvent.focus(window);
  act(() => vi.advanceTimersByTime(7_000));
  expect(art.dataset.cactusBlink).toBe("both");
});
