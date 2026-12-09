/**
 * pollsService (§16): Umfragen mit einer Stimme pro Nutzer.
 * - Lokale Umfrage: Erstellung sofort "running"; Mindestens 2 nicht-leere Optionen.
 *   `vote` ist der Chat-Pfad (`!vote`): nur bei "running", Umstimmen ersetzt die Stimme.
 * - Offizielle Umfrage (`createOfficial`): läuft auf Twitch (Helix `POST polls`). Twitch zählt die
 *   Stimmen; die App spiegelt Stand und Status per `sync` (Lesen von `GET polls`). Es gibt keine
 *   erfundenen Zwischenwerte: ohne erreichbares Twitch bleibt der zuletzt gelesene Stand stehen.
 * - Recap-Ereignis "poll-created" ist SEKUNDÄR (nach bestätigter Persistenz,
 *   Fehler warnt nur — §06).
 */

import type { Poll, PollStatus } from "@cactus/contracts";
import { communityRepo } from "@/services/database";
import { twitchApi, type TwitchPoll, type TwitchPollState } from "@/services/twitch/api";
import { recordRecapEventSafely } from "./recap";

/** Create-Input der CommunityPage: Frage + Optionslabels (bereits getrimmt). */
export interface PollCreateInput {
  question: string;
  options: string[];
}

export interface OfficialPollCreateInput extends PollCreateInput {
  durationSeconds: number;
}

const OFFICIAL_STATUS: Record<TwitchPollState, PollStatus> = {
  ACTIVE: "running",
  COMPLETED: "closed",
  TERMINATED: "closed",
  ARCHIVED: "closed",
  MODERATED: "cancelled",
  INVALID: "cancelled",
};

function cleanLines(input: PollCreateInput): { question: string; options: string[] } {
  const question = typeof input?.question === "string" ? input.question.trim() : "";
  if (question === "") {
    throw new Error("poll question must not be empty");
  }
  const options = (Array.isArray(input?.options) ? input.options : [])
    .map((o) => (typeof o === "string" ? o.trim() : ""))
    .filter((o) => o !== "");
  if (options.length < 2) {
    throw new Error(`poll needs at least 2 options (got ${options.length})`);
  }
  return { question, options };
}

/** Twitch-Stand in die lokale Umfrage übernehmen (Stimmen nach Reihenfolge der Antworten). */
async function mirror(poll: Poll, remote: TwitchPoll): Promise<Poll> {
  return communityRepo.applyOfficialPoll(poll.id, OFFICIAL_STATUS[remote.status], remote.choices.map((c) => c.votes));
}

export const pollsService = {
  async list(): Promise<Poll[]> {
    return communityRepo.listPolls();
  },

  async create(input: PollCreateInput): Promise<Poll> {
    const { question, options } = cleanLines(input);
    const poll = await communityRepo.createPoll({ question, options, status: "running" });
    await recordRecapEventSafely({ kind: "poll-created", pollId: poll.id, atMs: Date.now() });
    return poll;
  },

  /** Offizielle Twitch-Umfrage starten und lokal als Spiegel anlegen. */
  async createOfficial(input: OfficialPollCreateInput): Promise<Poll> {
    const { question, options } = cleanLines(input);
    const remote = await twitchApi.createPoll({ title: question, choices: options, durationSeconds: input.durationSeconds });
    let poll: Poll;
    try {
      poll = await communityRepo.createPoll({
        question: remote.title || question,
        options: remote.choices.length > 0 ? remote.choices.map((c) => c.title) : options,
        status: OFFICIAL_STATUS[remote.status],
        endsAtMs: Date.now() + input.durationSeconds * 1000,
        twitchId: remote.id,
      });
    } catch (error) {
      // Ohne lokalen Eintrag könnte die App die laufende Umfrage nie beenden und Twitch lehnt eine zweite ab.
      const cause = error instanceof Error ? error.message : String(error);
      const undone = await twitchApi.endPoll(remote.id, "ARCHIVED").then(() => true, () => false);
      throw new Error(
        undone
          ? `The poll could not be saved and was withdrawn from Twitch: ${cause}`
          : `The poll is running on Twitch but could not be saved (${cause}). End it on Twitch before starting another.`,
      );
    }
    await recordRecapEventSafely({ kind: "poll-created", pollId: poll.id, atMs: Date.now() });
    return poll;
  },

  /** Stimme aus dem Chat; liefert die frische Umfrage (inkl. neuer Zählung). */
  async vote(pollId: string, userId: string, optionIndex: number): Promise<Poll> {
    const poll = await communityRepo.getPoll(pollId);
    if (poll?.twitchId) {
      throw new Error("votes for an official Twitch poll are counted on Twitch");
    }
    return communityRepo.votePoll(pollId, userId, optionIndex);
  },

  async close(id: string): Promise<Poll> {
    const poll = await communityRepo.getPoll(id);
    if (poll === null) {
      throw new Error(`poll not found: ${id}`);
    }
    if (poll.status !== "running") {
      throw new Error(`poll cannot be closed (status: ${poll.status})`);
    }
    if (poll.twitchId) {
      return mirror(poll, await twitchApi.endPoll(poll.twitchId, "TERMINATED"));
    }
    return communityRepo.setPollStatus(id, "closed");
  },

  /**
   * Stand aller laufenden offiziellen Umfragen von Twitch lesen. Ein Lesefehler lässt den zuletzt
   * gespeicherten Stand stehen und wird gemeldet, ohne die übrigen Umfragen aufzuhalten.
   */
  async syncRunningOfficial(): Promise<{ changed: boolean; error?: string }> {
    const running = (await communityRepo.listPolls()).filter((p) => p.status === "running" && p.twitchId);
    let changed = false;
    let error: string | undefined;
    for (const poll of running) {
      try {
        const remote = await twitchApi.getPoll(poll.twitchId!);
        const next = await mirror(poll, remote);
        if (next.status !== poll.status || next.options.some((o, i) => o.votes !== poll.options[i]?.votes)) changed = true;
      } catch (err) {
        error = err instanceof Error ? err.message : String(err);
      }
    }
    return error === undefined ? { changed } : { changed, error };
  },
};
