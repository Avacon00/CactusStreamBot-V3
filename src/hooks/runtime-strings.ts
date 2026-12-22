/**
 * Laufzeit-Produktexte (gesprochene Ansagen, Alert-Titel) — DE/EN paritätisch.
 *
 * Diese Texte entstehen AUSSERHALB von React-Komponenten (Event-Routing) und
 * können useI18n nicht nutzen. Sprache = appearance.language aus dem
 * Settings-Store. openPoint: später in languages/{de,en}.json überführen
 * (Key-Sets bleiben identisch — hier wie dort dieselben Einträge).
 *
 * §03/§07: Es werden nur Fakten aus den Ereignissen eingesetzt (Name, Tier,
 * Bits, Viewer-Zahl) — keine erfundenen Inhalte, Beträge unverändert.
 */

import { readStoredLang } from "@/i18n/app-language";
import type { ReplayBlockReason } from "@/services/obs/replay-buffer";
import { useSettingsStore } from "@/stores/useSettingsStore";
import type { PublicFailure } from "./public-failure";

export type RuntimeLang = "de" | "en";

interface AlertText {
  title: string;
  message: string;
}

export interface RuntimeStrings {
  /**
   * Abo-Ansage (TTS, readResubs). EventSub channel.subscribe unterscheidet
   * NICHT zwischen Erst-Abo und Resub — der Text bleibt deshalb neutral
   * („abonniert"), statt eine nicht belegbare Wiederholung zu behaupten (§07).
   */
  sub(name: string, tier: string): string;
  /** Reward ohne Zuschauertext: Titel wird angesagt (nichts Erfundenes). */
  redemptionNoText(reward: string): string;
  alertFollow(name: string): AlertText;
  alertSub(name: string, tier: string | null, isGift: boolean): AlertText;
  /** Resub (channel.subscription.message); Monate nur, wenn Twitch sie liefert. */
  alertResub(name: string, months: number | null): AlertText;
  /** Geschenk-Abos mit Stückzahl (channel.subscription.gift `total`). */
  alertGift(name: string, count: number, tier: string | null): AlertText;
  alertBits(name: string, bits: number): AlertText;
  alertRaid(name: string, viewers: number): AlertText;
  alertHypeTrain(level: number, total: number, goal: number): AlertText;
  alertShieldMode(active: boolean, moderator: string): AlertText;
  alertAdBreak(durationSeconds: number): AlertText;
  /** Mit Link zum Kanal, damit die Meldung zum Stream führt. */
  discordStreamLive(channel: string): string;
  discordStreamOffline(): string;
  discordGiveawayWinner(title: string, winner: string): string;
  discordSongRequest(title: string, requestedBy: string): string;
  /** !sr-Antworten (§16): nur Fakten (Titel, Zustand), keine Versprechen. */
  srUsage(): string;
  srBadLink(): string;
  srDuplicate(): string;
  srQueueFull(): string;
  srLookupFailed(): string;
  /** Persistenzfehler (DB) — NICHT dasselbe wie Lookup-Fehler (§06: ehrlicher Grund). */
  srSaveFailed(): string;
  srAdded(title: string): string;
  /**
   * !vote-Antworten (§16, V2 rebuild/06:22 'Lokale Umfrage'): nur Fakten
   * (laufende Umfrage, Optionszahl, gezählte Stimme), keine Versprechen.
   */
  voteUsage(count: number): string;
  voteBadOption(count: number): string;
  voteNoPoll(): string;
  voteAccepted(label: string): string;
  voteFailed(): string;
  /** Eingebaute Chat-Befehle (§12, Stanbericht §5.1). */
  builtinPointsResponse(): string;
  builtinTopEmpty(): string;
  builtinTopResult(entries: string): string;
  builtinGameResponse(): string;
  builtinGameUnavailable(): string;
  builtinCoinflipHeads(): string;
  builtinCoinflipTails(): string;
  builtinCoinflipResponse(side: string): string;
  /** `!uptime`, `!followage`, `!lurk` (Befehlsvorlagen) und ihre Sonderfälle. */
  builtinUptimeResponse(): string;
  builtinUptimeOffline(): string;
  builtinFollowageResponse(): string;
  builtinFollowageNone(): string;
  builtinFollowageUnavailable(): string;
  builtinLurkResponse(): string;
  /** Follow-Dauer als Text („2 Jahre, 3 Monate“); Null-Anteile entfallen. */
  followageText(years: number, months: number, days: number): string;
  /** `!quote`: Zitate abrufen, hinzufügen (Moderation) und entfernen (Moderation). */
  quoteUsage(): string;
  quoteResponse(number: number, text: string, addedBy: string): string;
  quoteNone(): string;
  quoteNotFound(number: number): string;
  quoteAdded(number: number): string;
  quoteRemoved(number: number): string;
  quoteModsOnly(): string;
  /** `!permit`: Mod gibt einem Zuschauer kurz Links frei. */
  permitUsage(): string;
  permitGranted(user: string, seconds: number): string;
  builtinWatchtimeResponse(hours: string, points: number): string;
  builtinRouletteWin(amount: number, balance: number): string;
  builtinRouletteLose(amount: number, balance: number): string;
  builtinRouletteUsage(): string;
  builtinRouletteInsufficient(balance: number): string;
  builtinDuelUsage(): string;
  builtinDuelCreated(challenger: string, target: string, wager: number): string;
  builtinDuelNoPending(): string;
  builtinDuelAccepted(winner: string, loser: string, wager: number): string;
  builtinDuelAlreadyOpen(): string;
  builtinDuelTargetBusy(target: string): string;
  builtinDuelUnknownTarget(): string;
  builtinDuelTooMany(): string;
  builtinDuelUncovered(challenger: string): string;
  builtinDuelFailed(): string;
  builtinRedeemUsage(items: string): string;
  builtinRedeemShopDisabled(): string;
  builtinRedeemNotFound(itemId: string): string;
  builtinRedeemInsufficient(cost: number, balance: number): string;
  builtinRedeemSuccess(title: string, cost: number, balance: number): string;
  builtinRedeemSoundUnavailable(title: string): string;
  builtinRedeemSoundFailed(title: string): string;
  builtinRedeemRefundFailed(title: string): string;
  builtinShoutoutUsage(): string;
  builtinShoutoutUnknown(target: string): string;
  /** Hinweis an die Streamerin, wenn OBS fehlt (Replay speichern). */
  obsOffline(): string;
  builtinShoutoutResponse(target: string): string;
  builtinClipCreated(url: string): string;
  builtinClipFailed(reason: PublicFailure): string;
  builtinMarkerCreated(description: string): string;
  builtinMarkerFailed(reason: PublicFailure): string;
  builtinReplaySaved(): string;
  builtinReplayFailed(reason: PublicFailure): string;
  /** Systemmeldung im App-Chat, wenn das Sendebudget erschöpft ist (nie an Twitch). */
  chatLimitNotice(): string;
  /** Hinweis an die Streamerin mit dem genauen Grund eines gescheiterten Befehls (nie im Chat). */
  chatCommandFailed(command: string, detail: string): string;
  /** Toasts für den lokalen OBS-Clip bei !clip (nur für die Streamerin sichtbar, nicht im Chat). */
  localClipSaved(): string;
  localClipBufferStarted(): string;
  localClipFailed(reason: string): string;
  /** Replay-Grenzen der App, als Hinweis an die Streamerin. */
  replayBlocked(reason: ReplayBlockReason): string;
  /** Auto-Start des Replay-Puffers nach dem Verbinden fehlgeschlagen (z. B. Puffer in OBS nicht aktiviert). */
  replayBufferStartFailed(reason: string): string;
  /** Beim Verbinden wurden Browserquellen neu geladen, die noch ohne Verbindung zur App waren. */
  obsSourcesReloaded(names: string[]): string;
  builtinRaidUsage(): string;
  builtinRaidStarted(target: string): string;
  builtinRaidCancelled(): string;
  builtinRaidFailed(reason: PublicFailure): string;
}

/** Die einzigen Sätze, die ein gescheiterter Befehl in den Chat bringt (Audit N1). */
const PUBLIC_FAILURE_DE: Record<PublicFailure, string> = {
  general: "Bitte später noch einmal versuchen.",
  "rate-limit": "Zu viele Anfragen, bitte gleich noch einmal versuchen.",
  offline: "Der Stream ist gerade nicht live.",
  "marker-unavailable": "Marker gehen nur im laufenden Stream mit aktivierter Aufzeichnung.",
  "raid-pending": "Es läuft bereits ein Raid.",
  "no-raid": "Gerade ist kein Raid geplant.",
  "obs-offline": "OBS ist gerade nicht verbunden.",
  "replay-busy": "Ein Replay wird gerade gespeichert.",
  "replay-cooldown": "Replays sind kurz gesperrt, bitte gleich noch einmal versuchen.",
};

const PUBLIC_FAILURE_EN: Record<PublicFailure, string> = {
  general: "Please try again later.",
  "rate-limit": "Too many requests, please try again in a moment.",
  offline: "The stream is not live right now.",
  "marker-unavailable": "Markers need a live stream with VODs enabled.",
  "raid-pending": "A raid is already in progress.",
  "no-raid": "No raid is pending.",
  "obs-offline": "OBS is not connected right now.",
  "replay-busy": "A replay is being saved right now.",
  "replay-cooldown": "Replays are briefly locked, please try again in a moment.",
};

const DE: RuntimeStrings = {
  sub: (name, tier) => `${name} hat abonniert (Stufe ${tier})`,
  redemptionNoText: (reward) => reward,
  alertFollow: (name) => ({ title: "Neuer Follow", message: name }),
  alertSub: (name, tier, isGift) => ({
    title: isGift ? "Geschenk-Abo" : "Neues Abo",
    message: tier !== null ? `${name} (Stufe ${tier})` : name,
  }),
  alertResub: (name, months) => ({
    title: "Resub",
    message: months !== null ? `${name} — ${months} Monate` : name,
  }),
  alertGift: (name, count, tier) => ({
    title: count > 1 ? `${count} Geschenk-Abos` : "Geschenk-Abo",
    message: tier !== null ? `${name} (Stufe ${tier})` : name,
  }),
  alertBits: (name, bits) => ({ title: "Bits", message: `${name} — ${bits} Bits` }),
  alertRaid: (name, viewers) => ({ title: "Raid", message: `${name} — ${viewers} Viewer` }),
  alertHypeTrain: (level, total, goal) => ({
    title: `Hype Train Stufe ${level}`,
    message: goal > 0 ? `${total} / ${goal}` : `${total}`,
  }),
  alertShieldMode: (active, moderator) => ({
    title: active ? "Shield-Mode aktiv" : "Shield-Mode beendet",
    message: moderator || "",
  }),
  alertAdBreak: (durationSeconds) => ({
    title: "Werbepause",
    message: `${durationSeconds}s`,
  }),
  discordStreamLive: (channel) => (channel ? `Stream ist live: https://twitch.tv/${channel}` : "Stream ist live"),
  discordStreamOffline: () => "Stream ist beendet",
  discordGiveawayWinner: (title, winner) => `Verlosung „${title}“: Gewinner ist ${winner}`,
  discordSongRequest: (title, requestedBy) => `Songwunsch von ${requestedBy}: ${title}`,
  srUsage: () => "So geht’s: !sr <YouTube-Link oder Video-ID>",
  srBadLink: () => "Das ist kein gültiger YouTube-Link.",
  srDuplicate: () => "Der Song ist schon in der Warteschlange.",
  srQueueFull: () => "Die Warteschlange ist gerade voll.",
  srLookupFailed: () => "Video konnte nicht geprüft werden (YouTube nicht erreichbar?).",
  srSaveFailed: () => "Der Song konnte nicht gespeichert werden — bitte später erneut versuchen.",
  srAdded: (title) => `„${title}“ ist eingereiht.`,
  voteUsage: (count) => `So geht’s: !vote <1-${count}>`,
  voteBadOption: (count) => `Diese Option gibt es nicht — wähle eine Zahl von 1 bis ${count}.`,
  voteNoPoll: () => "Gerade läuft keine Umfrage.",
  voteAccepted: (label) => `Stimme gezählt: ${label}`,
  voteFailed: () => "Deine Stimme konnte nicht gezählt werden.",
  builtinPointsResponse: () => "@{user}, du hast {points} Punkte.",
  builtinTopEmpty: () => "Noch keine Punkte vergeben.",
  builtinTopResult: (entries) => `Top-Punkte: ${entries}`,
  builtinGameResponse: () => "Aktuelles Spiel: {game}",
  builtinGameUnavailable: () => "Aktuell ist kein Spiel gesetzt (Stream offline oder nicht verbunden).",
  builtinCoinflipHeads: () => "Kopf",
  builtinCoinflipTails: () => "Zahl",
  builtinCoinflipResponse: (side) => `@{user} wirft eine Münze: ${side}!`,
  builtinUptimeResponse: () => "Der Stream läuft seit {uptime}.",
  builtinUptimeOffline: () => "Der Stream ist gerade offline.",
  builtinFollowageResponse: () => "@{user} folgt seit {followage}.",
  builtinFollowageNone: () => "@{user}, du folgst diesem Kanal noch nicht.",
  builtinFollowageUnavailable: () => "Das Follow-Datum ist gerade nicht abrufbar.",
  builtinLurkResponse: () => "@{user} geht in den Lurk-Modus. Danke fürs Zuschauen!",
  followageText: (years, months, days) => {
    const parts: string[] = [];
    // Dativ nach „seit“: 1 Jahr, 2 Jahren.
    if (years > 0) parts.push(`${years} ${years === 1 ? "Jahr" : "Jahren"}`);
    if (months > 0) parts.push(`${months} ${months === 1 ? "Monat" : "Monaten"}`);
    if (days > 0 || parts.length === 0) parts.push(`${days} ${days === 1 ? "Tag" : "Tagen"}`);
    return parts.join(", ");
  },
  quoteUsage: () => "Nutzung: !quote [Nummer] · Moderation: !quote add <Text> · !quote del <Nummer>",
  quoteResponse: (number, text, addedBy) => `Zitat #${number}: „${text}“${addedBy !== "" ? ` (hinzugefügt von ${addedBy})` : ""}`,
  quoteNone: () => "Es gibt noch keine Zitate.",
  quoteNotFound: (number) => `Zitat #${number} gibt es nicht.`,
  quoteAdded: (number) => `Zitat #${number} gespeichert.`,
  quoteRemoved: (number) => `Zitat #${number} entfernt.`,
  quoteModsOnly: () => "Zitate hinzufügen und entfernen darf nur die Moderation.",
  permitUsage: () => "Nutzung: !permit <Name>",
  permitGranted: (user, seconds) => `@${user} darf jetzt ${seconds} Sekunden lang Links posten.`,
  builtinWatchtimeResponse: (hours, points) =>
    `@{user} schaut seit ${hours.replace(".", ",")} Std. zu und hat ${points} Punkte.`,
  builtinRouletteWin: (amount, balance) =>
    `@{user} gewinnt ${amount} Punkte im Roulette! Neuer Stand: ${balance}.`,
  builtinRouletteLose: (amount, balance) =>
    `@{user} verliert ${amount} Punkte im Roulette. Neuer Stand: ${balance}.`,
  builtinRouletteUsage: () => "@{user} Nutzung: !roulette <Einsatz|all>",
  builtinRouletteInsufficient: (balance) =>
    `@{user} Nicht genug Punkte für diesen Einsatz (Stand: ${balance}).`,
  builtinDuelUsage: () => "@{user} Nutzung: !duell @Name <Einsatz>",
  builtinDuelCreated: (challenger, target, wager) =>
    `@${challenger} fordert @${target} zu einem Duell um ${wager} Punkte heraus! Zum Annehmen: !accept`,
  builtinDuelNoPending: () => "@{user} Keine offene Duell-Herausforderung für dich.",
  builtinDuelAlreadyOpen: () => "@{user} Du hast schon eine offene Herausforderung. Sie verfällt nach zwei Minuten.",
  builtinDuelTargetBusy: (target) => `@{user} ${target} hat gerade schon eine offene Herausforderung.`,
  builtinDuelUnknownTarget: () => "@{user} Diese Person kenne ich nicht.",
  builtinDuelTooMany: () => "@{user} Gerade sind zu viele Duelle offen. Versuch es gleich noch einmal.",
  builtinDuelUncovered: (challenger) => `@{user} Das Duell ist abgesagt: ${challenger} hat nicht mehr genug Punkte.`,
  builtinDuelFailed: () => "@{user} Das Duell konnte gerade nicht gestartet oder gebucht werden.",
  builtinDuelAccepted: (winner, loser, wager) =>
    `@${winner} besiegt @${loser} im Duell und gewinnt ${wager} Punkte!`,
  builtinRedeemUsage: (items) =>
    items
      ? `@{user} Verfügbare Prämien (!redeem <Name>): ${items}`
      : "@{user} Aktuell sind keine Shop-Prämien aktiv.",
  builtinRedeemShopDisabled: () => "@{user} Der Punkte-Shop ist deaktiviert.",
  builtinRedeemNotFound: (itemId) => `@{user} Unbekannte Prämie "${itemId}".`,
  builtinRedeemInsufficient: (cost, balance) =>
    `@{user} Zu wenig Punkte (${balance}/${cost} benötigt).`,
  builtinRedeemSuccess: (title, cost, balance) =>
    `@{user} hat "${title}" für ${cost} Punkte eingelöst! Rest: ${balance}.`,
  builtinRedeemSoundUnavailable: (title) =>
    `Der Sound für „${title}“ ist nicht verfügbar. Es wurden keine Punkte abgezogen.`,
  builtinRedeemSoundFailed: (title) =>
    `Der Sound für „${title}“ konnte nicht abgespielt werden. Die Punkte wurden erstattet.`,
  builtinRedeemRefundFailed: (title) =>
    `Der Sound für „${title}“ ist fehlgeschlagen. Die Erstattung ist unbestätigt. Bitte den Punktestand prüfen.`,
  builtinShoutoutUsage: () => "@{user} Nutzung: !so @Kanal",
  builtinShoutoutUnknown: (target) => `@{user} Den Kanal „${target}“ gibt es nicht.`,
  obsOffline: () => PUBLIC_FAILURE_DE["obs-offline"],
  builtinShoutoutResponse: (target) =>
    `Schaut gerne bei @${target} vorbei! https://twitch.tv/${target}`,
  builtinClipCreated: (url) => `@{user} Clip erstellt: ${url}`,
  builtinClipFailed: (reason) => `@{user} Clip konnte nicht erstellt werden: ${PUBLIC_FAILURE_DE[reason]}`,
  builtinMarkerCreated: (description) =>
    description
      ? `@{user} Stream-Marker gesetzt: "${description}"`
      : "@{user} Stream-Marker gesetzt.",
  builtinMarkerFailed: (reason) => `@{user} Marker fehlgeschlagen: ${PUBLIC_FAILURE_DE[reason]}`,
  builtinReplaySaved: () => "@{user} OBS Replay-Buffer gespeichert!",
  builtinReplayFailed: (reason) => `@{user} Replay fehlgeschlagen: ${PUBLIC_FAILURE_DE[reason]}`,
  chatLimitNotice: () => "Sendelimit erreicht: Automatische Antworten werden kurz zurückgehalten.",
  chatCommandFailed: (command, detail) => `!${command} fehlgeschlagen: ${detail}`,
  localClipSaved: () => "Lokaler Clip: OBS-Replay-Puffer gespeichert.",
  localClipBufferStarted: () => "Lokaler Clip: Der Replay-Puffer lief nicht und wurde gestartet. Dieser Clip ist noch nicht gespeichert.",
  localClipFailed: (reason) => `Lokaler Clip nicht gespeichert: ${reason}`,
  replayBlocked: (reason) =>
    ({
      busy: PUBLIC_FAILURE_DE["replay-busy"],
      cooldown: PUBLIC_FAILURE_DE["replay-cooldown"],
      "low-disk": "Zu wenig freier Speicherplatz auf dem Aufnahmelaufwerk.",
      "disk-unknown": "Freier Speicherplatz ist nicht prüfbar, daher nicht gespeichert.",
    })[reason],
  replayBufferStartFailed: (reason) => `OBS-Replay-Puffer konnte nicht gestartet werden: ${reason}`,
  obsSourcesReloaded: (names) => `In OBS neu geladen, weil noch ohne Verbindung: ${names.join(", ")}`,
  builtinRaidUsage: () => "@{user} Nutzung: !raid <Kanal>",
  builtinRaidStarted: (target) => `Raid zu @${target} gestartet!`,
  builtinRaidCancelled: () => "Aktiver Raid abgebrochen.",
  builtinRaidFailed: (reason) => `Raid-Aktion fehlgeschlagen: ${PUBLIC_FAILURE_DE[reason]}`,
};

const EN: RuntimeStrings = {
  sub: (name, tier) => `${name} subscribed (tier ${tier})`,
  redemptionNoText: (reward) => reward,
  alertFollow: (name) => ({ title: "New follow", message: name }),
  alertSub: (name, tier, isGift) => ({
    title: isGift ? "Gift sub" : "New sub",
    message: tier !== null ? `${name} (tier ${tier})` : name,
  }),
  alertResub: (name, months) => ({
    title: "Resub",
    message: months !== null ? `${name} — ${months} months` : name,
  }),
  alertGift: (name, count, tier) => ({
    title: count > 1 ? `${count} gift subs` : "Gift sub",
    message: tier !== null ? `${name} (tier ${tier})` : name,
  }),
  alertBits: (name, bits) => ({ title: "Bits", message: `${name} — ${bits} bits` }),
  alertRaid: (name, viewers) => ({ title: "Raid", message: `${name} — ${viewers} viewers` }),
  alertHypeTrain: (level, total, goal) => ({
    title: `Hype Train level ${level}`,
    message: goal > 0 ? `${total} / ${goal}` : `${total}`,
  }),
  alertShieldMode: (active, moderator) => ({
    title: active ? "Shield Mode enabled" : "Shield Mode disabled",
    message: moderator || "",
  }),
  alertAdBreak: (durationSeconds) => ({
    title: "Commercial break",
    message: `${durationSeconds}s`,
  }),
  discordStreamLive: (channel) => (channel ? `Stream is live: https://twitch.tv/${channel}` : "Stream is live"),
  discordStreamOffline: () => "Stream is offline",
  discordGiveawayWinner: (title, winner) => `Giveaway “${title}”: winner is ${winner}`,
  discordSongRequest: (title, requestedBy) => `Song request by ${requestedBy}: ${title}`,
  srUsage: () => "Usage: !sr <YouTube link or video ID>",
  srBadLink: () => "That is not a valid YouTube link.",
  srDuplicate: () => "That song is already in the queue.",
  srQueueFull: () => "The queue is full right now.",
  srLookupFailed: () => "Could not verify the video (YouTube unreachable?).",
  srSaveFailed: () => "Could not save the song request — please try again later.",
  srAdded: (title) => `“${title}” has been queued.`,
  voteUsage: (count) => `Usage: !vote <1-${count}>`,
  voteBadOption: (count) => `That option does not exist — pick a number from 1 to ${count}.`,
  voteNoPoll: () => "No poll is running right now.",
  voteAccepted: (label) => `Vote counted: ${label}`,
  voteFailed: () => "Your vote could not be counted.",
  builtinPointsResponse: () => "@{user}, you have {points} points.",
  builtinTopEmpty: () => "No points recorded yet.",
  builtinTopResult: (entries) => `Top points: ${entries}`,
  builtinGameResponse: () => "Current game: {game}",
  builtinGameUnavailable: () => "No current game available (stream offline or not connected).",
  builtinCoinflipHeads: () => "Heads",
  builtinCoinflipTails: () => "Tails",
  builtinCoinflipResponse: (side) => `@{user} flips a coin: ${side}!`,
  builtinUptimeResponse: () => "The stream has been live for {uptime}.",
  builtinUptimeOffline: () => "The stream is offline right now.",
  builtinFollowageResponse: () => "@{user} has followed for {followage}.",
  builtinFollowageNone: () => "@{user}, you are not following this channel yet.",
  builtinFollowageUnavailable: () => "The follow date is not available right now.",
  builtinLurkResponse: () => "@{user} is lurking now. Thanks for watching!",
  followageText: (years, months, days) => {
    const parts: string[] = [];
    if (years > 0) parts.push(`${years} ${years === 1 ? "year" : "years"}`);
    if (months > 0) parts.push(`${months} ${months === 1 ? "month" : "months"}`);
    if (days > 0 || parts.length === 0) parts.push(`${days} ${days === 1 ? "day" : "days"}`);
    return parts.join(", ");
  },
  quoteUsage: () => "Usage: !quote [number] · Mods: !quote add <text> · !quote del <number>",
  quoteResponse: (number, text, addedBy) => `Quote #${number}: "${text}"${addedBy !== "" ? ` (added by ${addedBy})` : ""}`,
  quoteNone: () => "There are no quotes yet.",
  quoteNotFound: (number) => `Quote #${number} does not exist.`,
  quoteAdded: (number) => `Quote #${number} saved.`,
  quoteRemoved: (number) => `Quote #${number} removed.`,
  quoteModsOnly: () => "Only moderators can add or remove quotes.",
  permitUsage: () => "Usage: !permit <name>",
  permitGranted: (user, seconds) => `@${user} may post links for the next ${seconds} seconds.`,
  builtinWatchtimeResponse: (hours, points) =>
    `@{user} has watched for ${hours} hrs and has ${points} points.`,
  builtinRouletteWin: (amount, balance) =>
    `@{user} won ${amount} points in roulette! New balance: ${balance}.`,
  builtinRouletteLose: (amount, balance) =>
    `@{user} lost ${amount} points in roulette. New balance: ${balance}.`,
  builtinRouletteUsage: () => "@{user} Usage: !roulette <amount|all>",
  builtinRouletteInsufficient: (balance) =>
    `@{user} Not enough points for that wager (balance: ${balance}).`,
  builtinDuelUsage: () => "@{user} Usage: !duell @user <amount>",
  builtinDuelCreated: (challenger, target, wager) =>
    `@${challenger} challenges @${target} to a duel for ${wager} points! Type !accept to fight.`,
  builtinDuelNoPending: () => "@{user} No pending duel challenge for you.",
  builtinDuelAlreadyOpen: () => "@{user} You already have an open challenge. It expires after two minutes.",
  builtinDuelTargetBusy: (target) => `@{user} ${target} already has an open challenge.`,
  builtinDuelUnknownTarget: () => "@{user} I don't know that person.",
  builtinDuelTooMany: () => "@{user} Too many duels are open right now. Try again in a moment.",
  builtinDuelUncovered: (challenger) => `@{user} The duel is off: ${challenger} no longer has enough points.`,
  builtinDuelFailed: () => "@{user} The duel could not be started or booked right now.",
  builtinDuelAccepted: (winner, loser, wager) =>
    `@${winner} defeated @${loser} in a duel and won ${wager} points!`,
  builtinRedeemUsage: (items) =>
    items
      ? `@{user} Available rewards (!redeem <name>): ${items}`
      : "@{user} No shop rewards are currently active.",
  builtinRedeemShopDisabled: () => "@{user} The points shop is disabled.",
  builtinRedeemNotFound: (itemId) => `@{user} Unknown reward "${itemId}".`,
  builtinRedeemInsufficient: (cost, balance) =>
    `@{user} Not enough points (${balance}/${cost} required).`,
  builtinRedeemSuccess: (title, cost, balance) =>
    `@{user} redeemed "${title}" for ${cost} points! Remaining: ${balance}.`,
  builtinRedeemSoundUnavailable: (title) =>
    `The sound for “${title}” is unavailable. No points were deducted.`,
  builtinRedeemSoundFailed: (title) =>
    `The sound for “${title}” could not be played. Your points were refunded.`,
  builtinRedeemRefundFailed: (title) =>
    `The sound for “${title}” failed. The refund is unconfirmed. Please check the points balance.`,
  builtinShoutoutUsage: () => "@{user} Usage: !so @channel",
  builtinShoutoutUnknown: (target) => `@{user} There is no channel called "${target}".`,
  obsOffline: () => PUBLIC_FAILURE_EN["obs-offline"],
  builtinShoutoutResponse: (target) =>
    `Check out @${target}! https://twitch.tv/${target}`,
  builtinClipCreated: (url) => `@{user} Clip created: ${url}`,
  builtinClipFailed: (reason) => `@{user} Could not create clip: ${PUBLIC_FAILURE_EN[reason]}`,
  builtinMarkerCreated: (description) =>
    description
      ? `@{user} Stream marker created: "${description}"`
      : "@{user} Stream marker created.",
  builtinMarkerFailed: (reason) => `@{user} Marker failed: ${PUBLIC_FAILURE_EN[reason]}`,
  builtinReplaySaved: () => "@{user} OBS replay buffer saved!",
  builtinReplayFailed: (reason) => `@{user} Replay failed: ${PUBLIC_FAILURE_EN[reason]}`,
  chatLimitNotice: () => "Send limit reached: automatic replies are held back for a moment.",
  chatCommandFailed: (command, detail) => `!${command} failed: ${detail}`,
  localClipSaved: () => "Local clip: OBS replay buffer saved.",
  localClipBufferStarted: () => "Local clip: the replay buffer was not running and has been started. This clip is not saved.",
  localClipFailed: (reason) => `Local clip not saved: ${reason}`,
  replayBlocked: (reason) =>
    ({
      busy: PUBLIC_FAILURE_EN["replay-busy"],
      cooldown: PUBLIC_FAILURE_EN["replay-cooldown"],
      "low-disk": "Not enough free space on the recording drive.",
      "disk-unknown": "Free disk space cannot be checked, so nothing was saved.",
    })[reason],
  replayBufferStartFailed: (reason) => `The OBS replay buffer could not be started: ${reason}`,
  obsSourcesReloaded: (names) => `Reloaded in OBS because they had no connection yet: ${names.join(", ")}`,
  builtinRaidUsage: () => "@{user} Usage: !raid <channel>",
  builtinRaidStarted: (target) => `Started raid to @${target}!`,
  builtinRaidCancelled: () => "Pending raid cancelled.",
  builtinRaidFailed: (reason) => `Raid action failed: ${PUBLIC_FAILURE_EN[reason]}`,
};

export function currentRuntimeLang(): RuntimeLang {
  // Dieselbe Quelle wie der LanguageProvider (Befund 11.11.): Der Topbar-
  // Sprachschalter ändert NUR den Provider, nicht appearance.language — las man
  // hier den Settings-Store, liefen UI und Ansagen in verschiedenen Sprachen.
  const stored = readStoredLang();
  if (stored !== null) return stored;
  const lang = useSettingsStore.getState().settings?.appearance.language;
  return lang === "en" ? "en" : "de";
}

export function runtimeStringsFor(lang: RuntimeLang): RuntimeStrings {
  return lang === "en" ? EN : DE;
}

export function runtimeStrings(): RuntimeStrings {
  return runtimeStringsFor(currentRuntimeLang());
}
