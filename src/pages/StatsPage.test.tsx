// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import type { StreamSummary } from "@cactus/core";
import { LANG_STORAGE_KEY } from "@/i18n/app-language";
import { LanguageProvider } from "@/i18n/i18n-provider";

const { repo } = vi.hoisted(() => ({
  repo: { listStreams: vi.fn(), getStream: vi.fn(), topEarners: vi.fn() },
}));
vi.mock("@/services/database/repositories/stats", () => ({ statsRepo: repo }));

import StatsPage from "./StatsPage";

const H = 3_600_000;
const NOW = Date.now();

function stream(patch: Partial<StreamSummary> = {}): StreamSummary {
  return {
    sessionId: "s1",
    startedAtMs: NOW - 2 * H,
    endedAtMs: NOW - 1 * H,
    durationMs: 1 * H,
    running: false,
    follows: 3,
    subs: 2,
    bits: 150,
    raids: 1,
    raidViewers: 20,
    commands: 4,
    viewers: { peak: 88, average: 41.4, samples: 30 },
    ...patch,
  };
}

function detailFor(summary: StreamSummary, withCurve = true) {
  return {
    summary,
    events: [
      { kind: "command-run" as const, commandId: "1", commandName: "!so", atMs: 1 },
      { kind: "command-run" as const, commandId: "1", commandName: "!so", atMs: 2 },
      { kind: "reward-redemption" as const, rewardId: "r", rewardTitle: "Airhorn", userId: "u", atMs: 3 },
    ],
    curve: withCurve ? [{ atMs: NOW - 2 * H, viewers: 10 }, { atMs: NOW - 2 * H + 60_000, viewers: 88 }] : [],
  };
}

function show() {
  return render(
    <LanguageProvider>
      <MemoryRouter>
        <StatsPage />
      </MemoryRouter>
    </LanguageProvider>,
  );
}

beforeEach(() => {
  localStorage.setItem(LANG_STORAGE_KEY, "de");
  vi.clearAllMocks();
  repo.topEarners.mockResolvedValue([{ userId: "u1", displayName: "Anna", earnedTotal: 1200 }]);
});
afterEach(cleanup);

it("zeigt einen ehrlichen Leerzustand ohne Streams", async () => {
  repo.listStreams.mockResolvedValue([]);
  show();
  expect(await screen.findByText("Noch keine Streams gespeichert")).toBeInTheDocument();
});

it("zeigt Summen, Streams und die Details des neuesten Streams mit Kurve", async () => {
  const s = stream();
  repo.listStreams.mockResolvedValue([s]);
  repo.getStream.mockResolvedValue(detailFor(s));
  show();
  const list = await screen.findByRole("list", { name: "Streams" });
  expect(within(list).getByText(/Spitze: 88/)).toBeInTheDocument();
  expect(await screen.findByRole("img", { name: /Spitze 88, Durchschnitt 41/ })).toBeInTheDocument();
  expect(screen.getByText("Befehle genutzt")).toBeInTheDocument();
  expect(screen.getByText("!so")).toBeInTheDocument();
  expect(screen.getByText("Airhorn")).toBeInTheDocument();
  expect(repo.getStream).toHaveBeenCalledWith("s1");
});

it("Stream ohne Zuschauer-Stichproben sagt das offen und erfindet keine Zahl", async () => {
  const s = stream({ viewers: null });
  repo.listStreams.mockResolvedValue([s]);
  repo.getStream.mockResolvedValue(detailFor(s, false));
  show();
  expect(await screen.findByText(/keine Zuschauerzahlen gespeichert/)).toBeInTheDocument();
  expect(within(screen.getByRole("list", { name: "Streams" })).getByText(/Spitze: keine Daten/)).toBeInTheDocument();
  expect(screen.queryByRole("img", { name: /Zuschauer von/ })).not.toBeInTheDocument();
});

it("der Zeitraum filtert die Summen, die Liste bleibt vollständig", async () => {
  const recent = stream({ sessionId: "neu", follows: 5 });
  const old = stream({ sessionId: "alt", startedAtMs: NOW - 60 * 24 * H, follows: 100 });
  repo.listStreams.mockResolvedValue([recent, old]);
  repo.getStream.mockResolvedValue(detailFor(recent));
  const user = userEvent.setup();
  show();
  await screen.findByRole("list", { name: "Streams" });
  const group = screen.getByRole("radiogroup", { name: "Zeitraum" });
  expect(within(group).getByRole("radio", { name: "30 Tage" })).toHaveAttribute("aria-checked", "true");
  const tiles = () => screen.getByText("Neue Follower", { selector: "span" }).parentElement as HTMLElement;
  expect(tiles()).toHaveTextContent("5");
  await user.click(within(group).getByRole("radio", { name: "Alles" }));
  expect(tiles()).toHaveTextContent("105");
  expect(within(screen.getByRole("list", { name: "Streams" })).getAllByRole("button")).toHaveLength(2);
});

it("Klick auf einen anderen Stream lädt dessen Details", async () => {
  const a = stream({ sessionId: "a" });
  const b = stream({ sessionId: "b", startedAtMs: NOW - 10 * H });
  repo.listStreams.mockResolvedValue([a, b]);
  repo.getStream.mockImplementation(async (id: string) => detailFor(id === "a" ? a : b));
  const user = userEvent.setup();
  show();
  const list = await screen.findByRole("list", { name: "Streams" });
  await user.click(within(list).getAllByRole("button")[1]!);
  await waitFor(() => expect(repo.getStream).toHaveBeenCalledWith("b"));
});

it("zeigt einen Ladefehler mit Wiederholen statt eines leeren Verlaufs", async () => {
  repo.listStreams.mockRejectedValueOnce(new Error("db kaputt"));
  repo.listStreams.mockResolvedValue([]);
  const user = userEvent.setup();
  show();
  expect(await screen.findByText(/db kaputt/)).toBeInTheDocument();
  expect(screen.queryByText("Noch keine Streams gespeichert")).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: /erneut|wiederholen|retry/i }));
  expect(await screen.findByText("Noch keine Streams gespeichert")).toBeInTheDocument();
});

it("Top-Zuschauer sind nach Punkten benannt, nicht als Chat-Ranking", async () => {
  repo.listStreams.mockResolvedValue([]);
  show();
  expect(await screen.findByText("Anna")).toBeInTheDocument();
  expect(screen.getByText(/1\.200 Punkte/)).toBeInTheDocument();
  expect(screen.getByText(/Chatnachrichten werden nicht gezählt/)).toBeInTheDocument();
});
