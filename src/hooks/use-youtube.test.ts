import { beforeEach, expect, it, vi } from "vitest";

const { start, locked } = vi.hoisted(() => ({ start: vi.fn(async () => undefined), locked: { youtube: true } }));
vi.mock("@/lib/platform-locks", () => ({ isPlatformLocked: () => locked.youtube }));
vi.mock("@/services/database", () => ({ settingsRepo: { getAll: async () => ({ "youtube.enabled": true }) } }));
vi.mock("@/services/security", () => ({ securityService: { onAvailable: vi.fn() } }));
vi.mock("@/services/youtube/chat", () => ({
  youtubeChat: { start, isRunning: () => false, wasManuallyStopped: () => false, isWaitingForVault: () => false },
}));

import { requestYoutubeChatStart } from "./use-youtube";

beforeEach(() => start.mockClear());

it("startet den YouTube-Chat nicht, solange YouTube gesperrt ist", async () => {
  locked.youtube = true;
  await requestYoutubeChatStart();
  await requestYoutubeChatStart(true);
  expect(start).not.toHaveBeenCalled();
});

it("startet ein eingerichtetes Konto wieder, sobald die Sperre aufgehoben ist", async () => {
  locked.youtube = false;
  await requestYoutubeChatStart();
  expect(start).toHaveBeenCalledOnce();
});
