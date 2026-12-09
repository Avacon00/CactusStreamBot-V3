// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";

const { status, getAll } = vi.hoisted(() => ({ status: vi.fn(), getAll: vi.fn() }));
vi.mock("@/services/devices/deck", () => ({ deckService: { status } }));
vi.mock("@/services/database/repositories/settings", () => ({ settingsRepo: { getAll, setMany: vi.fn() } }));

import { useDeck } from "./use-deck";

function Probe({ id }: { id: string }) {
  const deck = useDeck();
  return <p data-testid={id}>{deck.status === null ? "unknown" : deck.status.paired ? "paired" : "unpaired"}</p>;
}

describe("useDeck", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    status.mockReset().mockResolvedValue({ paired: true, connected: true });
    getAll.mockReset().mockResolvedValue({ "devices.deck.enabled": true });
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("runs one shared poll for every mounted consumer", async () => {
    render(<><Probe id="a" /><Probe id="b" /><Probe id="c" /><Probe id="d" /></>);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(status).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("d")).toHaveTextContent("paired");
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(status).toHaveBeenCalledTimes(2);
  });

  it("stops polling when the last consumer unmounts and starts unknown on the next mount", async () => {
    const view = render(<Probe id="a" />);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    view.unmount();
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(status).toHaveBeenCalledTimes(1);
    status.mockImplementation(() => new Promise(() => undefined));
    render(<Probe id="again" />);
    expect(screen.getByTestId("again")).toHaveTextContent("unknown");
  });
});
