import { expect, it, vi } from "vitest";

const { runById } = vi.hoisted(() => ({ runById: vi.fn(async () => ({ status: "ok", steps: [] })) }));
vi.mock("@/services/actions/engine", () => ({ createActionEngine: () => ({ runById }) }));
vi.mock("@/services/twitch/auth", () => ({ twitchAuth: { loadConfig: async () => ({ channelName: "kaktuskanal" }) } }));

import { runActionFromKey, runActionManually } from "./use-actions";

it("eine Taste löst mit dem eigenen Kanal aus, nur der Test mit Beispielwerten", async () => {
  await runActionFromKey("a1");
  expect(runById).toHaveBeenLastCalledWith("a1", { user: "kaktuskanal", userId: "", text: "" });
  await runActionManually("a1");
  expect(runById).toHaveBeenLastCalledWith("a1");
});
