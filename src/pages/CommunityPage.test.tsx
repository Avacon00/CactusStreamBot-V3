// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Giveaway } from "@cactus/contracts";
import { LANG_STORAGE_KEY } from "@/i18n/app-language";
import { LanguageProvider } from "@/i18n";
import { useChatStore } from "@/stores/useChatStore";
import { useCommunityStore } from "@/stores/useCommunityStore";
import CommunityPage from "./CommunityPage";

const { communityRepo } = vi.hoisted(() => ({
  communityRepo: {
    listGiveaways: vi.fn(),
    createGiveaway: vi.fn(),
    saveGiveawayEvidence: vi.fn(),
  },
}));
vi.mock("@/services/database", () => ({ communityRepo }));
const { missingScopes } = vi.hoisted(() => ({ missingScopes: vi.fn() }));
vi.mock("@/services/twitch/scopes", () => ({ missingScopes }));

const winner: Giveaway = {
  id: "giveaway-1", title: "Cactus mug", keyword: "mug", status: "ended",
  winnerId: "viewer", winnerDisplayName: "Viewer", createdAtMs: 1000, endedAtMs: 2000, entries: [],
};
const initial = useCommunityStore.getInitialState();

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  localStorage.setItem(LANG_STORAGE_KEY, "en");
  vi.resetAllMocks();
  communityRepo.listGiveaways.mockResolvedValue([]);
  missingScopes.mockResolvedValue([]);
  useCommunityStore.setState({ ...initial, loadAll: initial.loadGiveaways }, true);
});

afterEach(() => {
  cleanup();
  useChatStore.getState().clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  localStorage.removeItem(LANG_STORAGE_KEY);
});

function show() {
  return render(<LanguageProvider><CommunityPage /></LanguageProvider>);
}

it("starts a giveaway with the configured reply window, entry timer and subscriber requirement", async () => {
  communityRepo.createGiveaway.mockImplementation(async (input) => ({ ...input, id: "new", entries: [] }));
  const user = userEvent.setup();
  show();

  await user.clear(screen.getByLabelText("Keyword"));
  await user.type(screen.getByLabelText("Keyword"), "!cactus");
  await user.clear(screen.getByLabelText("Response window (minutes)"));
  await user.type(screen.getByLabelText("Response window (minutes)"), "4");
  await user.type(screen.getByLabelText("Entry timer (minutes)"), "10");
  await user.click(screen.getByRole("checkbox", { name: "Twitch subscribers only" }));
  await user.click(screen.getByRole("button", { name: "Start giveaway" }));

  expect(communityRepo.createGiveaway).toHaveBeenCalledExactlyOnceWith({
    title: "!cactus", keyword: "cactus", status: "running", responseWindowMinutes: 4,
    createdAtMs: expect.any(Number), entryClosesAtMs: expect.any(Number), subscribersOnly: true,
  });
  const input = communityRepo.createGiveaway.mock.calls[0]![0];
  expect(input.entryClosesAtMs - input.createdAtMs).toBe(600_000);
});

it("keeps failed evidence drafts and reloads the final outcome with its reason and note", async () => {
  communityRepo.listGiveaways.mockResolvedValue([winner]);
  communityRepo.saveGiveawayEvidence
    .mockRejectedValueOnce(new Error("database error"))
    .mockImplementationOnce(async (_id, _winnerId, _atMs, evidence) => ({
      ...winner, evidence: { ...evidence, savedAtMs: 3000 },
    }));
  const user = userEvent.setup();
  show();
  const section = within(screen.getByRole("region", { name: "Giveaway evidence" }));

  expect(await section.findByText("Open")).toBeVisible();
  expect(section.getByRole("checkbox", { name: "Prize received" })).not.toBeChecked();
  expect(section.getByRole("button", { name: "Save evidence" })).toBeDisabled();
  await user.type(section.getByLabelText("Reason if the prize was not received"), "No delivery address");
  await user.type(section.getByLabelText("Moderator or streamer note"), "Followed up");
  await user.click(section.getByRole("button", { name: "Save evidence" }));
  expect(await section.findByRole("alert")).toHaveTextContent("input is preserved");
  expect(section.getByLabelText("Moderator or streamer note")).toHaveValue("Followed up");

  await user.click(section.getByRole("button", { name: "Save evidence" }));
  expect(await section.findByText("Final")).toBeVisible();
  expect(communityRepo.saveGiveawayEvidence).toHaveBeenLastCalledWith(winner.id, winner.winnerId, winner.endedAtMs, {
    prizeReceived: false, reason: "No delivery address", moderatorNote: "Followed up",
  });

  const toggle = section.getByRole("button", { name: "Giveaway evidence" });
  await user.click(toggle);
  await user.click(toggle);
  expect(section.getByLabelText("Reason if the prize was not received")).toHaveValue("No delivery address");
  expect(section.getByLabelText("Moderator or streamer note")).toHaveValue("Followed up");
  await user.click(section.getByRole("checkbox", { name: "Prize received" }));
  expect(section.getByLabelText("Reason if the prize was not received")).toBeDisabled();
});

it("shows the winner countdown and real chat, then offers a redraw when time expires", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(2000);
  communityRepo.listGiveaways.mockResolvedValue([{
    ...winner,
    responseDeadlineAtMs: 62_000,
    entries: [
      { userId: "viewer", displayName: "Viewer", enteredAtMs: 1100 },
      { userId: "other", displayName: "Other fan", enteredAtMs: 1200 },
    ],
  }]);
  await act(async () => { show(); });

  expect(screen.getByText("Ask the winner to reply in Twitch chat within 1m 00s.")).toBeVisible();
  expect(screen.queryByRole("button", { name: /^Draw another winner: / })).not.toBeInTheDocument();
  await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
  act(() => useChatStore.getState().push({
    id: "twitch:message", messageId: "message", provider: "twitch", channelId: "channel",
    userId: "viewer", displayName: "Viewer", roles: ["everyone"], text: "Thanks for the stream!",
    timestampMs: Date.now(),
  }));
  expect(screen.getByText("Thanks for the stream!")).toBeVisible();
  expect(screen.getByText("Response window expired")).toBeVisible();
  expect(screen.getByRole("button", { name: /^Draw another winner: / })).toBeEnabled();
});

async function fillPoll(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText("Question"), "Which game?");
  await user.type(screen.getByLabelText("Answer options 1"), "A");
  await user.type(screen.getByLabelText("Answer options 2"), "B");
}

it("starts an official Twitch poll with the chosen duration when the token allows it", async () => {
  const createOfficialPoll = vi.fn().mockResolvedValue(true);
  const createPoll = vi.fn().mockResolvedValue(true);
  useCommunityStore.setState({ createOfficialPoll, createPoll });
  const user = userEvent.setup();
  show();
  await fillPoll(user);

  const toggle = await screen.findByRole("switch", { name: "Start as an official Twitch poll" });
  await vi.waitFor(() => expect(toggle).toBeEnabled());
  await user.click(toggle);
  await user.click(within(screen.getByRole("radiogroup", { name: "Duration" })).getByRole("radio", { name: "10 min" }));
  await user.click(screen.getByRole("button", { name: "Start poll" }));

  expect(createPoll).not.toHaveBeenCalled();
  expect(createOfficialPoll).toHaveBeenCalledExactlyOnceWith({ question: "Which game?", options: ["A", "B"], durationSeconds: 600 });
});

it("keeps the official switch off and explains the missing scope, polls then stay local", async () => {
  missingScopes.mockResolvedValue(["channel:manage:polls"]);
  const createOfficialPoll = vi.fn().mockResolvedValue(true);
  const createPoll = vi.fn().mockResolvedValue(true);
  useCommunityStore.setState({ createOfficialPoll, createPoll });
  const user = userEvent.setup();
  show();
  await fillPoll(user);

  const toggle = await screen.findByRole("switch", { name: "Start as an official Twitch poll" });
  await vi.waitFor(() => expect(toggle).toBeDisabled());
  expect(screen.getByText(/lacks the scope channel:manage:polls/)).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Start poll" }));
  expect(createPoll).toHaveBeenCalledExactlyOnceWith({ question: "Which game?", options: ["A", "B"] });
  expect(createOfficialPoll).not.toHaveBeenCalled();
});

it("starts an official prediction with the betting window and offers lock, resolve and cancel", async () => {
  const createOfficialPrediction = vi.fn().mockResolvedValue(true);
  useCommunityStore.setState({
    createOfficialPrediction,
    predictions: {
      data: [{
        id: "p1", title: "Boss down?", status: "open", twitchId: "tw", createdAtMs: 1,
        outcomes: [{ id: "o1", title: "Yes", points: 10, backers: 1 }, { id: "o2", title: "No", points: 0, backers: 0 }],
      }],
      loading: false, error: null,
    },
  });
  const user = userEvent.setup();
  show();

  expect(await screen.findByText("Boss down?")).toBeVisible();
  for (const name of ["Lock: Boss down?", "Resolve: Boss down?", "Cancel: Boss down?"]) {
    expect(screen.getByRole("button", { name })).toBeVisible();
  }
  await user.type(screen.getByLabelText("Title"), "Next boss?");
  await user.type(screen.getByLabelText("Outcomes 1"), "Yes");
  await user.type(screen.getByLabelText("Outcomes 2"), "No");
  // Nur noch offiziell: Eine lokale Vorhersage hätte niemanden, der tippen kann.
  expect(screen.queryByRole("switch", { name: /official Twitch prediction/ })).not.toBeInTheDocument();
  await user.click(screen.getByRole("radio", { name: "2 min" }));
  await user.click(screen.getByRole("button", { name: "Start prediction" }));
  expect(createOfficialPrediction).toHaveBeenCalledExactlyOnceWith({ title: "Next boss?", outcomes: ["Yes", "No"], windowSeconds: 120 });
});

it("clears a sync error once nothing official is running any more and never overlaps two syncs", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  let release: (value: string | null) => void = () => {};
  const syncOfficial = vi.fn()
    .mockImplementationOnce(() => new Promise<string | null>((resolve) => { release = resolve; }))
    .mockResolvedValue("Twitch API 500");
  const running = {
    id: "p1", question: "Q", status: "running" as const, twitchId: "tw", createdAtMs: 1,
    options: [{ index: 0, label: "A", votes: 0 }, { index: 1, label: "B", votes: 0 }],
  };
  useCommunityStore.setState({ syncOfficial, polls: { data: [running], loading: false, error: null } });
  show();

  await vi.advanceTimersByTimeAsync(15_000);
  expect(syncOfficial).toHaveBeenCalledTimes(1);
  release("Twitch API 500");
  expect(await screen.findByText(/Twitch API 500/)).toBeVisible();

  useCommunityStore.setState({ polls: { data: [{ ...running, status: "closed" }], loading: false, error: null } });
  await vi.advanceTimersByTimeAsync(5_000);
  await vi.waitFor(() => expect(screen.queryByText(/Twitch API 500/)).not.toBeInTheDocument());
});

it("names each card action after its card and ties option groups and the scope hint to their controls", async () => {
  missingScopes.mockResolvedValue(["channel:manage:polls"]);
  const poll = (id: string, question: string) => ({
    id, question, status: "running" as const, createdAtMs: 1,
    options: [{ index: 0, label: "A", votes: 0 }, { index: 1, label: "B", votes: 0 }],
  });
  const prediction = (id: string, title: string) => ({
    id, title, status: "open" as const, createdAtMs: 1,
    outcomes: [{ id: `${id}-1`, title: "Yes", points: 0, backers: 0 }, { id: `${id}-2`, title: "No", points: 0, backers: 0 }],
  });
  useCommunityStore.setState({
    polls: { data: [poll("p1", "First poll"), poll("p2", "Second poll")], loading: false, error: null },
    predictions: { data: [prediction("r1", "Boss one"), prediction("r2", "Boss two")], loading: false, error: null },
  });
  show();

  for (const name of ["Close: First poll", "Close: Second poll", "Resolve: Boss one", "Resolve: Boss two", "Lock: Boss one", "Cancel: Boss two"]) {
    expect(await screen.findByRole("button", { name })).toBeVisible();
  }
  for (const name of ["First poll", "Second poll", "Boss one", "Boss two"]) {
    expect(screen.getByRole("heading", { level: 3, name })).toBeVisible();
  }
  expect(screen.getByRole("group", { name: "Answer options" })).toBeVisible();
  expect(screen.getByRole("group", { name: "Outcomes" })).toBeVisible();
  const toggle = screen.getByRole("switch", { name: "Start as an official Twitch poll" });
  await vi.waitFor(() => expect(toggle).toBeDisabled());
  expect(toggle).toHaveAccessibleDescription(/lacks the scope channel:manage:polls/);
});

it("liest die Stimmen einer laufenden Chat-Umfrage nach, während die Seite offen ist", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const running = {
    id: "p1", question: "Welches Spiel?", status: "running" as const, createdAtMs: 1,
    options: [{ index: 0, label: "A", votes: 0 }, { index: 1, label: "B", votes: 0 }],
  };
  const loadPolls = vi.fn(async () => {
    useCommunityStore.setState({ polls: { data: [{ ...running, options: [{ index: 0, label: "A", votes: 7 }, running.options[1]!] }], loading: false, error: null } });
  });
  useCommunityStore.setState({ loadPolls, loadAll: async () => undefined, polls: { data: [running], loading: false, error: null } });
  show();

  await vi.advanceTimersByTimeAsync(2_100);
  expect(loadPolls).toHaveBeenCalled();
  expect(await screen.findByText(/7 votes/)).toBeVisible();
  vi.useRealTimers();
});

it("benennt die Rückfrage beim Abbrechen einer Vorhersage eindeutig", async () => {
  useCommunityStore.setState({
    loadAll: async () => undefined,
    predictions: { data: [{ id: "r1", title: "Boss one", status: "open" as const, createdAtMs: 1, outcomes: [{ id: "a", title: "Yes", points: 0, backers: 0 }, { id: "b", title: "No", points: 0, backers: 0 }] }], loading: false, error: null },
  });
  const user = userEvent.setup();
  show();
  await user.click(await screen.findByRole("button", { name: "Cancel: Boss one" }));
  const dialog = await screen.findByRole("alertdialog").catch(() => screen.getByRole("dialog"));
  expect(within(dialog).getByRole("button", { name: "Cancel prediction" })).toBeVisible();
  expect(within(dialog).getByRole("button", { name: "Back" })).toBeVisible();
});
