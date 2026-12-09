/**
 * giveawaysService (§16): Giveaway-Lebenszyklus mit ehrlicher Ziehung.
 * - Ziehung wählt crypto-zufällig (crypto.getRandomValues, nicht
 *   Math.random) aus den PERSISTIERTEN Einträgen.
 * - Null Einträge → Beendigung OHNE Gewinner; die UI zeigt "kein Gewinner"
 *   (niemals wird ein Gewinner erfunden, §03/§06).
 * - Nach einem verpassten Antwortfenster kann ein anderer Teilnehmer gezogen werden.
 * - Recap-Ereignis "giveaway-drawn" ist SEKUNDÄR: die Ziehung ist bereits
 *   persistiert; ein Ereignis-Fehler warnt nur (recordRecapEventSafely).
 */

import type { Giveaway, GiveawayEvidenceInput } from "@cactus/contracts";
import { runtimeStrings } from "@/hooks/runtime-strings";
import { communityRepo } from "@/services/database";
import { discordService } from "@/services/discord";
import { recordRecapEventSafely } from "./recap";

export interface GiveawayCreateInput {
  title: string;
  keyword: string;
  responseWindowMinutes?: number;
  entryWindowMinutes?: number;
  subscribersOnly?: boolean;
}

const MINUTE_MS = 60_000;
const KEYWORD = /^!?[a-z0-9_-]{1,32}$/i;
export const DEFAULT_GIVEAWAY_RESPONSE_WINDOW_MINUTES = 3;

export function isGiveawayKeyword(value: string): boolean {
  return KEYWORD.test(value.trim());
}

function deadline(now: number, minutes: number, minimum: number, field: string): number {
  const atMs = now + minutes * MINUTE_MS;
  if (!Number.isSafeInteger(minutes) || minutes < minimum || Number.isNaN(new Date(atMs).getTime())) {
    throw new Error(`giveaway ${field} must be a valid whole number of minutes (minimum ${minimum})`);
  }
  return atMs;
}

/**
 * Crypto-Zufallsindex. Modulo-Bias bei 2^32 Grundraum ist für realistische
 * Teilnehmerzahlen (< 10^6) vernachlässigbar und wird hier bewusst nicht
 * über Rejection-Sampling kompliziert.
 */
function drawIndex(count: number): number {
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  const value = buf[0];
  if (value === undefined) {
    // Praktisch unmöglich (getRandomValues füllt den Puffer) — aber lieber
    // ehrlich werfen als mit undefined rechnen.
    throw new Error("crypto.getRandomValues did not fill the buffer");
  }
  return value % count;
}

async function loadGiveaway(id: string): Promise<Giveaway> {
  const giveaway = await communityRepo.getGiveaway(id);
  if (giveaway === null) {
    throw new Error(`giveaway not found: ${id}`);
  }
  return giveaway;
}

function requireRunning(giveaway: Giveaway, action: string): void {
  if (giveaway.status !== "running") {
    throw new Error(`giveaway cannot be ${action} (status: ${giveaway.status})`);
  }
}

export function canRedrawGiveaway(giveaway: Giveaway, now: number): boolean {
  return giveaway.status === "ended" && !!giveaway.winnerId &&
    giveaway.responseDeadlineAtMs !== undefined && now >= giveaway.responseDeadlineAtMs &&
    giveaway.winnerRespondedAtMs === undefined && giveaway.evidence === undefined &&
    giveaway.entries.some((entry) => entry.userId !== giveaway.winnerId);
}

async function drawWinner(giveaway: Giveaway, redraw: boolean, now: number): Promise<Giveaway> {
  const entries = redraw ? giveaway.entries.filter((entry) => entry.userId !== giveaway.winnerId) : giveaway.entries;
  const draw = { endedAtMs: now, expectedEntryCount: giveaway.entries.length };
  if (entries.length === 0) {
    return communityRepo.setGiveawayStatus(giveaway, "ended", draw);
  }
  const winner = entries[drawIndex(entries.length)];
  if (!winner) throw new Error(`giveaway "${giveaway.id}" lost its entries during the draw — please retry`);

  const { responseWindowMinutes } = giveaway;
  const drawn = await communityRepo.setGiveawayStatus(giveaway, "ended", {
    ...draw,
    winnerId: winner.userId,
    winnerDisplayName: winner.displayName,
    ...(responseWindowMinutes !== undefined
      ? { responseDeadlineAtMs: deadline(now, responseWindowMinutes, 1, "response window") }
      : {}),
  });
  await recordRecapEventSafely({
    kind: "giveaway-drawn",
    giveawayId: giveaway.id,
    winnerId: winner.userId,
    atMs: now,
  });
  void discordService.notify(
    "giveaway-winner",
    runtimeStrings().discordGiveawayWinner(drawn.title, winner.displayName),
  );
  return drawn;
}

export const giveawaysService = {
  async list(): Promise<Giveaway[]> {
    return communityRepo.listGiveaways();
  },

  /** Neues Giveaway, sofort "running" (die UI kennt keinen Draft-Dialog). */
  async create(input: GiveawayCreateInput): Promise<Giveaway> {
    const title = typeof input?.title === "string" ? input.title.trim() : "";
    const keyword = typeof input?.keyword === "string" ? input.keyword.trim().replace(/^!+/, "") : "";
    if (!isGiveawayKeyword(keyword)) {
      throw new Error("giveaway keyword must contain 1–32 letters, numbers, underscores or hyphens");
    }
    const now = Date.now();
    const {
      entryWindowMinutes = 0,
      responseWindowMinutes = DEFAULT_GIVEAWAY_RESPONSE_WINDOW_MINUTES,
      subscribersOnly,
    } = input;
    const entryClosesAtMs = deadline(now, entryWindowMinutes, 0, "entry timer");
    deadline(now, responseWindowMinutes, 1, "response window");
    return communityRepo.createGiveaway({
      title: title || `!${keyword}`,
      keyword,
      status: "running",
      createdAtMs: now,
      responseWindowMinutes,
      ...(entryWindowMinutes > 0 ? { entryClosesAtMs } : {}),
      ...(subscribersOnly === true ? { subscribersOnly } : {}),
    });
  },

  /** Teilnahme via Chat-Keyword; false wenn nicht laufend/bereits eingetragen. */
  async enter(id: string, userId: string, displayName: string, isSubscriber = false): Promise<boolean> {
    return communityRepo.addGiveawayEntry(id, userId, displayName, undefined, isSubscriber);
  },

  async enterByKeyword(keyword: string, userId: string, displayName: string, isSubscriber = false): Promise<boolean> {
    const running = await communityRepo.listRunningGiveawayKeywords();
    const giveaway = running.find((entry) => entry.keyword.replace(/^!+/, "").toLowerCase() === keyword);
    return giveaway ? giveawaysService.enter(giveaway.id, userId, displayName, isSubscriber) : false;
  },

  async recordResponse(userId: string, timestampMs: number): Promise<void> {
    if (Number.isSafeInteger(timestampMs)) await communityRepo.recordGiveawayResponse(userId, timestampMs);
  },

  async draw(id: string): Promise<Giveaway> {
    const giveaway = await loadGiveaway(id);
    requireRunning(giveaway, "drawn");
    return drawWinner(giveaway, false, Date.now());
  },

  async redraw(id: string): Promise<Giveaway> {
    const giveaway = await loadGiveaway(id);
    const now = Date.now();
    if (!canRedrawGiveaway(giveaway, now)) {
      throw new Error("giveaway redraw requires an expired response window and another entrant, with evidence still open");
    }
    return drawWinner(giveaway, true, now);
  },

  /** Beenden ohne Ziehung (z. B. Abbruch durch den Streamer). */
  async close(id: string): Promise<Giveaway> {
    const giveaway = await loadGiveaway(id);
    requireRunning(giveaway, "closed");
    return communityRepo.setGiveawayStatus(giveaway, "ended", { endedAtMs: Date.now() });
  },

  async saveEvidence(
    id: string,
    winnerId: string,
    drawnAtMs: number | undefined,
    input: GiveawayEvidenceInput,
  ): Promise<Giveaway> {
    const reason = input.prizeReceived ? "" : input.reason.trim();
    if (!input.prizeReceived && !reason) throw new Error("giveaway evidence requires a reason when the prize was not received");
    return communityRepo.saveGiveawayEvidence(id, winnerId, drawnAtMs, {
      prizeReceived: input.prizeReceived,
      reason,
      moderatorNote: input.moderatorNote.trim(),
    });
  },
};
