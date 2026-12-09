/**
 * predictionsService (§16): Vorhersagen mit Ausgängen (Outcomes).
 * - Erstellung sofort "open"; `lock` beendet die Einsatzphase (Chat-Pfad
 *   "!prediction lock" bzw. spätere UI); `resolve` ist aus "open" UND
 *   "locked" erlaubt — die lokale V3 hat keinen Twitch-API-Zwang, und ein
 *   toter Zustand (open ohne Lock-Aktion) wäre unehrlich gegenüber dem
 *   Streamer-Workflow.
 * - Der Gewinner-Ausgang MUSS zur Vorhersage gehören (Repo validiert);
 *   Punkte/Backers bleiben unverändert (keine erfundenen Auszahlungen —
 *   Punktverrechnung folgt mit dem Loyalty-Chat-Pfad, §11).
 * - `back` ist der Chat-Einsatzpfad: nur bei "open", ganzzahlige Punkte > 0.
 * - Offizielle Vorhersage (`createOfficial`): läuft auf Twitch (Helix `POST predictions`), Zuschauer
 *   setzen echte Kanalpunkte. Sperren, Auflösen und Abbrechen gehen zuerst an Twitch; lokal wird nur
 *   gespeichert, was Twitch bestätigt hat. Stand und Einsätze spiegelt `syncOfficial`.
 */

import type { Prediction, PredictionStatus } from "@cactus/contracts";
import { communityRepo } from "@/services/database";
import { twitchApi, type TwitchPrediction, type TwitchPredictionState } from "@/services/twitch/api";

/** Create-Input der CommunityPage: Titel + Ausgangslabels (bereits getrimmt). */
export interface PredictionCreateInput {
  title: string;
  outcomes: string[];
}

export interface OfficialPredictionCreateInput extends PredictionCreateInput {
  windowSeconds: number;
}

const OFFICIAL_STATUS: Record<TwitchPredictionState, PredictionStatus> = {
  ACTIVE: "open",
  LOCKED: "locked",
  RESOLVED: "resolved",
  CANCELED: "cancelled",
};

/** Twitch-Stand übernehmen: Status, Gewinner und Kanalpunkte/Teilnehmer je Ausgang. */
async function mirror(prediction: Prediction, remote: TwitchPrediction): Promise<Prediction> {
  await communityRepo.applyOfficialOutcomeTotals(
    prediction.id,
    remote.outcomes.map((o) => ({ id: o.id, points: o.channelPoints, backers: o.users })),
  );
  return communityRepo.setPredictionStatus(prediction.id, OFFICIAL_STATUS[remote.status], remote.winningOutcomeId);
}

async function loadOfficial(id: string): Promise<Prediction & { twitchId: string }> {
  const prediction = await communityRepo.getPrediction(id);
  if (prediction === null) {
    throw new Error(`prediction not found: ${id}`);
  }
  if (!prediction.twitchId) {
    throw new Error(`prediction is not an official Twitch prediction: ${id}`);
  }
  return { ...prediction, twitchId: prediction.twitchId };
}

export const predictionsService = {
  async list(): Promise<Prediction[]> {
    return communityRepo.listPredictions();
  },

  async create(input: PredictionCreateInput): Promise<Prediction> {
    const title = typeof input?.title === "string" ? input.title.trim() : "";
    if (title === "") {
      throw new Error("prediction title must not be empty");
    }
    const outcomes = (Array.isArray(input?.outcomes) ? input.outcomes : [])
      .map((o) => (typeof o === "string" ? o.trim() : ""))
      .filter((o) => o !== "");
    if (outcomes.length < 2) {
      throw new Error(`prediction needs at least 2 outcomes (got ${outcomes.length})`);
    }
    return communityRepo.createPrediction({ title, outcomes, status: "open" });
  },

  /** Offizielle Twitch-Vorhersage starten; die Ausgänge übernehmen Twitchs eigene IDs. */
  async createOfficial(input: OfficialPredictionCreateInput): Promise<Prediction> {
    const title = typeof input?.title === "string" ? input.title.trim() : "";
    const outcomes = (Array.isArray(input?.outcomes) ? input.outcomes : [])
      .map((o) => (typeof o === "string" ? o.trim() : ""))
      .filter((o) => o !== "");
    const remote = await twitchApi.createPrediction({ title, outcomes, windowSeconds: input.windowSeconds });
    try {
      return await communityRepo.createPrediction({
        title: remote.title || title,
        outcomes: remote.outcomes.map((o) => o.title),
        status: OFFICIAL_STATUS[remote.status],
        twitch: { id: remote.id, outcomeIds: remote.outcomes.map((o) => o.id) },
      });
    } catch (error) {
      // Ohne lokalen Eintrag könnte die App die laufende Vorhersage nie lösen und Twitch lehnt eine zweite ab.
      const cause = error instanceof Error ? error.message : String(error);
      const undone = await twitchApi.updatePrediction(remote.id, { status: "CANCELED" }).then(() => true, () => false);
      throw new Error(
        undone
          ? `The prediction could not be saved and was cancelled on Twitch (all channel points refunded): ${cause}`
          : `The prediction is running on Twitch but could not be saved (${cause}). Cancel it on Twitch before starting another.`,
      );
    }
  },

  /** Einsatzphase beenden (Chat-Pfad; bei einer offiziellen Vorhersage zuerst bei Twitch). */
  async lock(id: string): Promise<Prediction> {
    const prediction = await communityRepo.getPrediction(id);
    if (prediction === null) {
      throw new Error(`prediction not found: ${id}`);
    }
    if (prediction.status !== "open") {
      throw new Error(`prediction cannot be locked (status: ${prediction.status})`);
    }
    if (prediction.twitchId) {
      return mirror(prediction, await twitchApi.updatePrediction(prediction.twitchId, { status: "LOCKED" }));
    }
    return communityRepo.setPredictionStatus(id, "locked");
  },

  async resolve(id: string, winningOutcomeId: string): Promise<Prediction> {
    const prediction = await communityRepo.getPrediction(id);
    if (prediction === null) {
      throw new Error(`prediction not found: ${id}`);
    }
    if (prediction.status !== "open" && prediction.status !== "locked") {
      throw new Error(`prediction cannot be resolved (status: ${prediction.status})`);
    }
    if (typeof winningOutcomeId !== "string" || winningOutcomeId === "") {
      throw new Error("winning outcome must be selected");
    }
    // Zugehörigkeit wird zusätzlich im Repo geprüft (Defense in Depth).
    if (!prediction.outcomes.some((o) => o.id === winningOutcomeId)) {
      throw new Error(`outcome "${winningOutcomeId}" does not belong to prediction "${id}"`);
    }
    if (prediction.twitchId) {
      return mirror(
        prediction,
        await twitchApi.updatePrediction(prediction.twitchId, { status: "RESOLVED", winningOutcomeId }),
      );
    }
    return communityRepo.setPredictionStatus(id, "resolved", winningOutcomeId);
  },

  /** Abbrechen: bei Twitch bekommen alle Teilnehmer ihre Kanalpunkte zurück. */
  async cancel(id: string): Promise<Prediction> {
    const prediction = await communityRepo.getPrediction(id);
    if (prediction === null) {
      throw new Error(`prediction not found: ${id}`);
    }
    if (prediction.status !== "open" && prediction.status !== "locked") {
      throw new Error(`prediction cannot be cancelled (status: ${prediction.status})`);
    }
    if (prediction.twitchId) {
      return mirror(prediction, await twitchApi.updatePrediction(prediction.twitchId, { status: "CANCELED" }));
    }
    return communityRepo.setPredictionStatus(id, "cancelled");
  },

  /** Stand aller offenen/gesperrten offiziellen Vorhersagen von Twitch lesen. */
  async syncRunningOfficial(): Promise<{ changed: boolean; error?: string }> {
    const active = (await communityRepo.listPredictions()).filter(
      (p) => p.twitchId && (p.status === "open" || p.status === "locked"),
    );
    let changed = false;
    let error: string | undefined;
    for (const prediction of active) {
      try {
        const official = await loadOfficial(prediction.id);
        const next = await mirror(official, await twitchApi.getPrediction(official.twitchId));
        if (
          next.status !== prediction.status ||
          next.outcomes.some((o, i) => o.points !== prediction.outcomes[i]?.points || o.backers !== prediction.outcomes[i]?.backers)
        ) changed = true;
      } catch (err) {
        error = err instanceof Error ? err.message : String(err);
      }
    }
    return error === undefined ? { changed } : { changed, error };
  },

  /** Einsatz aus dem Chat: Punkte auf einen Ausgang buchen (nur bei "open"). */
  async back(id: string, outcomeId: string, points: number): Promise<Prediction> {
    const prediction = await communityRepo.getPrediction(id);
    if (prediction === null) {
      throw new Error(`prediction not found: ${id}`);
    }
    if (prediction.twitchId) {
      throw new Error("points for an official Twitch prediction are placed on Twitch");
    }
    if (prediction.status !== "open") {
      throw new Error(`prediction is not open for backing (status: ${prediction.status})`);
    }
    if (!Number.isInteger(points) || points <= 0) {
      throw new Error(`backing points must be a positive whole number, got: ${points}`);
    }
    if (!prediction.outcomes.some((o) => o.id === outcomeId)) {
      throw new Error(`outcome "${outcomeId}" does not belong to prediction "${id}"`);
    }
    await communityRepo.addBacking(outcomeId, points, 1);
    const fresh = await communityRepo.getPrediction(id);
    if (fresh === null) {
      throw new Error(`prediction vanished after backing: ${id}`);
    }
    return fresh;
  },
};
