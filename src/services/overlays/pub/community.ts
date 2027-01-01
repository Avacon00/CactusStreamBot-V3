/**
 * Community-Publisher (§15/§16): community, session-recap, poll-prediction,
 * goals, subathon.
 *
 * Datenquelle sind die ECHTEN Community-Services (Recap-Ereignisse, Polls,
 * Predictions, Ziele & Subathon) — niemals der UI-Store (keine Lade-/Fehlerzustände
 * der Seiten beeinflussen, keine Spinner-Flicker durch Publisher-Polling).
 * Lesefehler werden NIE als leerer Bestand publiziert (§06): bei Fehlern bleibt
 * der letzte Zustand stehen, eine Warnung wird genau einmal geloggt.
 */

import { alertTierLabel, type Poll, type Prediction, type SessionRecapEvent } from "@cactus/contracts";
import { goalsService } from "@/services/community/goals";
import { pollsService } from "@/services/community/polls";
import { predictionsService } from "@/services/community/predictions";
import { recapService } from "@/services/community/recap";
import {
  type NativeEngagementSnapshot,
  nativePollSnapshot,
  nativePredictionSnapshot,
} from "@/services/twitch/eventsub";

import type { OverlayPublisher, PublisherContext } from "../types";

/** Poll-Intervall: lokale SQLite-Lesen sind billig, 5s ist overlay-frisch. */
const POLL_INTERVAL_MS = 5000;
/** Renderer cappt selbst bei 50 — wir liefern nicht mehr (Payload klein halten). */
const FEED_LIMIT = 50;

/** Recap-Ereignis → ehrliche Klartextzeile (Overlay ist englisch, wie die Renderer). */
function eventText(e: SessionRecapEvent): string {
  switch (e.kind) {
    case "follow":
      return `New follower: ${e.displayName}`;
    case "sub":
      return `New subscription: ${e.displayName}${e.tier ? ` (tier ${alertTierLabel(e.tier)})` : ""}`;
    case "resub":
      return `Resubscription: ${e.displayName}${typeof e.months === "number" ? ` (${e.months} months)` : ""}`;
    case "giftsub":
      return `${e.displayName} gifted ${e.count} subscription${e.count === 1 ? "" : "s"}`;
    case "raid":
      return `Raid from ${e.displayName} (${e.viewers} viewers)`;
    case "bits":
      return `${e.displayName} cheered ${e.amount} bits`;
    case "reward-redemption":
      return `Reward redeemed: ${e.rewardTitle}`;
    // Befehlsaufrufe (auch Timer) und Moderation gehören nicht ins Bild: leer = nicht anzeigen.
    case "command-run":
    case "mod-action":
      return "";
    case "tts-spoken":
      return `TTS message spoken (${e.textLength} characters)`;
    case "song-played":
      return `Song played: ${e.title}`;
    case "poll-created":
      return "Poll started";
    case "giveaway-drawn":
      return "Giveaway winner drawn";
    default:
      return "";
  }
}

/** Gemeinsames Gerüst: Intervall + isPaired-Gate + Warn-einmal + Änderungsguard. */
function intervalPublisher(
  id: string,
  route: "community" | "session-recap" | "poll-prediction" | "goals" | "subathon",
  collect: () => Promise<unknown | null>,
  subscribeChange?: (onChange: () => void) => (() => void) | undefined,
): OverlayPublisher {
  let timer: ReturnType<typeof setInterval> | null = null;
  let unsubscribeChange: (() => void) | undefined;
  let warned = false;
  let lastJson: string | null = null;
  let ctx: PublisherContext | null = null;

  async function tick(): Promise<void> {
    if (ctx === null || !ctx.isPaired(route)) return;
    try {
      const data = await collect();
      // null = Lesefehler/unbrauchbar → letzten Zustand NICHT überschreiben (§06).
      if (data === null) return;
      const json = JSON.stringify(data);
      if (json === lastJson) return; // keine Generation ohne echte Änderung zählen
      lastJson = json;
      warned = false;
      ctx.publish(route, data);
    } catch (err) {
      if (!warned) {
        warned = true;
        console.warn(
          "%s", `[overlays] ${id}: collect failed (keeping last state):`,
          err instanceof Error ? err.message : String(err),
        );
      }
    }
  }

  return {
    id,
    start(c) {
      ctx = c;
      if (timer !== null) return;
      timer = setInterval(() => void tick(), POLL_INTERVAL_MS);
      unsubscribeChange = subscribeChange?.(() => void tick());
      void tick();
    },
    stop() {
      if (timer !== null) clearInterval(timer);
      if (unsubscribeChange !== undefined) unsubscribeChange();
      timer = null;
      unsubscribeChange = undefined;
      ctx = null;
      lastJson = null;
      warned = false;
    },
    resync(target) {
      if (target !== route) return;
      lastJson = null; // nächster Tick sendet den echten Zustand, auch wenn er sich nicht geändert hat
      return tick();
    },
  };
}

/** community: laufender Recap als Aktivitäts-Feed (letzte 50 Ereignisse). */
const communityFeed = intervalPublisher("pub:community", "community", async () => {
  const recap = await recapService.getCurrent();
  if (recap === null) return { feed: [] };
  const feed = recap.events
    .map((e) => ({ text: eventText(e), atMs: e.atMs }))
    .filter((entry) => entry.text !== "")
    .slice(-FEED_LIMIT);
  return { feed };
});

/** session-recap: echte Zählwerte aus den Recap-Ereignissen. */
const sessionRecap = intervalPublisher("pub:session-recap", "session-recap", async () => {
  const recap = await recapService.getCurrent();
  if (recap === null) return { stats: [] };
  let follows = 0;
  let subs = 0;
  let gifted = 0;
  let bits = 0;
  let raids = 0;
  let commands = 0;
  let tts = 0;
  let songs = 0;
  for (const e of recap.events) {
    switch (e.kind) {
      case "follow":
        follows += 1;
        break;
      case "sub":
      case "resub":
        subs += 1;
        break;
      case "giftsub":
        gifted += e.count;
        break;
      case "bits":
        bits += e.amount;
        break;
      case "raid":
        raids += 1;
        break;
      case "command-run":
        commands += 1;
        break;
      case "tts-spoken":
        tts += 1;
        break;
      case "song-played":
        songs += 1;
        break;
      default:
        break;
    }
  }
  return {
    stats: [
      { label: "Followers", value: follows },
      { label: "Subscriptions", value: subs },
      { label: "Gifted subs", value: gifted },
      { label: "Bits", value: bits },
      { label: "Raids", value: raids },
      { label: "Commands", value: commands },
      { label: "TTS", value: tts },
      { label: "Songs", value: songs },
      { label: "Events total", value: recap.events.length },
    ],
  };
});

/**
 * Mischregel für die poll-prediction-Route (§16) — eine Route, ein Bild:
 *
 * 1. Läuft eine lokale Umfrage (SQLite, von der Community-Seite) → sie gewinnt.
 * 2. Sonst läuft eine lokale Prediction → sie gewinnt.
 * 3. Sonst nimmt der EventSub-Spiegel einen nativen Twitch-Lauf — zuerst den
 *    Poll, dann die Prediction.
 * 4. Sonst Leerzustand.
 *
 * Begründung der Reihenfolge: Die lokalen Läufe erzeugt und beendet die App
 * selbst (Community-Seite, Steuerungsroute des Renderers). Ein nativer Lauf
 * darf diesen Zustand nicht verdrängen, sonst säße der Operator vor einem
 * Overlay, dessen Anzeige er nicht bedienen kann. Native Läufe sind reine
 * Lese-Spiegel und füllen die Route genau dann, wenn lokal nichts läuft.
 * Läuft beides gleichzeitig, zeigt die Route den lokalen Lauf; der native Lauf
 * ist in dieser Zeit unsichtbar und übernimmt, sobald lokal nichts mehr aktiv
 * ist. Grenzen ehrlich: Die nativen Läufe erscheinen NUR auf dieser Route —
 * für Poll/Prediction werden weder Recap-Ereignisse geschrieben noch Alerts
 * veröffentlicht (beides war nicht beauftragt und erfindet hier keine Daten).
 */
export function mixEngagementState(
  polls: Poll[],
  predictions: Prediction[],
  nativePoll: NativeEngagementSnapshot | null,
  nativePrediction: NativeEngagementSnapshot | null,
): {
  title: string;
  status: string;
  options: Array<{ label: string; votes: number }>;
} {
  const activePoll = polls.find((p) => p.status === "running");
  if (activePoll !== undefined) {
    return {
      title: activePoll.question,
      status: activePoll.status,
      options: activePoll.options.map((o) => ({ label: o.label, votes: o.votes })),
    };
  }
  const activePrediction = predictions.find((p) => p.status === "open" || p.status === "locked");
  if (activePrediction !== undefined) {
    return {
      title: activePrediction.title,
      status: activePrediction.status,
      // „votes" = gesetzte Kanalpunkte (ehrliche Größe der Prediction).
      options: activePrediction.outcomes.map((o) => ({ label: o.title, votes: o.points })),
    };
  }
  // Ab hier: native Twitch-Läufe. Der Status kommt aus der Payload
  // (running/open/locked bzw. der Endstatus), nichts wird umgeschrieben.
  for (const native of [nativePoll, nativePrediction]) {
    if (native === null) continue;
    return { title: native.title, status: native.status, options: native.options };
  }
  return { title: "Poll", status: "", options: [] };
}

/** poll-prediction: aktiver Poll/Prediction mit echten Stimmen (lokal + nativ). */
const pollPrediction = intervalPublisher("pub:poll-prediction", "poll-prediction", async () => {
  const [polls, predictions] = await Promise.all([pollsService.list(), predictionsService.list()]);
  return mixEngagementState(
    polls,
    predictions,
    nativePollSnapshot(),
    nativePredictionSnapshot(),
  );
});

/** goals: konfigurierte Stream-Ziele aus goalsService (sofortiger Push bei Änderung + 5s-Poll). */
const goalsPublisher = intervalPublisher(
  "pub:goals",
  "goals",
  async () => {
    const goals = await goalsService.listGoals();
    return {
      goals: goals.map((g) => ({ label: g.label, current: g.current, target: g.target })),
    };
  },
  (onChange) => goalsService.onChange?.(onChange),
);

/** subathon: laufender oder pausierter Subathon-Timer aus goalsService (sofortiger Push bei Änderung + 5s-Poll). */
const subathonPublisher = intervalPublisher(
  "pub:subathon",
  "subathon",
  async () => {
    return goalsService.getSubathon();
  },
  (onChange) => goalsService.onChange?.(onChange),
);

export const publishers: OverlayPublisher[] = [
  communityFeed,
  sessionRecap,
  pollPrediction,
  goalsPublisher,
  subathonPublisher,
];
