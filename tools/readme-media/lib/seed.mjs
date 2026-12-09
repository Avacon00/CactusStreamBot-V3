/**
 * Erfundene Beispieldaten für die README-Screenshots. Alle Namen, Zahlen und Texte sind frei erfunden;
 * es gibt keinen Bezug zu echten Konten. Sprache: `de` oder `en` (nur Texte, die der Nutzer selbst eingibt).
 */

export const CHANNEL = { login: "kakteen_kai", displayName: "Kakteen_Kai", id: "100200300" };

const MIN = 60_000;

export function seedDatabase(db, lang, now = Date.now()) {
  const de = lang === "de";
  const t = (a, b) => (de ? a : b);
  const set = (key, value) =>
    db.prepare("INSERT OR REPLACE INTO settings (key, value, updated_at_ms) VALUES (?, ?, ?)").run(key, JSON.stringify(value), now);

  // ── Einstellungen ───────────────────────────────────────────────────────────
  set("wizard.completed", true);
  set("twitch.enabled", true);
  set("twitch.channelName", CHANNEL.login);
  set("twitch.channelId", CHANNEL.id);
  set("twitch.clientId", "demo-client-id");
  set("twitch.tokenSource", "device");
  set("obs.enabled", true);
  set("obs.host", "127.0.0.1");
  set("obs.port", 4455);
  set("appearance.reducedMotion", true); // ruhige, reproduzierbare Bilder
  set("commands.builtinsSeeded", true);
  set("commands.builtinsSeedVersion", 2);
  set("dashboard.mode", "live");
  set("songrequests.enabled", true);
  set("songrequests.playbackTarget", "obs");
  set("community.loyalty.enabled", true);
  set("community.loyalty.shopEnabled", true);
  set("community.loyalty.pointsPerMessage", 2);
  set("community.loyalty.shop", [
    { id: "shop-1", code: "hydrate", title: t("Trink-Erinnerung", "Hydration reminder"), cost: 150, enabled: true },
    { id: "shop-2", code: "airhorn", title: "Airhorn", cost: 300, enabled: true },
    { id: "shop-3", code: "cactus", title: t("Kaktus des Tages", "Cactus of the day"), cost: 500, enabled: true },
  ]);
  set("community.goals", [
    { id: "g1", label: t("Follower-Ziel", "Follower goal"), current: 842, target: 1000 },
    { id: "g2", label: t("Sub-Ziel", "Sub goal"), current: 37, target: 50 },
  ]);
  set("community.subathon", { label: "Subathon", endsAtMs: now + 95 * MIN, current: 18, goal: 50 });
  set("discord.webhookEnabled", false);
  set("moderation.escalation", {
    enabled: true,
    resetMinutes: 30,
    steps: [{ action: "delete" }, { action: "timeout", timeoutSeconds: 60 }, { action: "timeout", timeoutSeconds: 600 }, { action: "timeout", timeoutSeconds: 3600 }],
  });
  set("moderation.botProtection", { enabled: true, windowSeconds: 15, minUniqueUsers: 4, action: "timeout", timeoutSeconds: 600 });
  set("moderation.rules", [
    { id: "r-caps", kind: "caps", enabled: true, action: "delete", params: { maxCapsPercent: 70, maxConsecutiveCaps: 15, minTextLength: 20 } },
    { id: "r-links", kind: "links", enabled: true, action: "delete", params: { allowList: ["twitch.tv", "youtube.com"], blockList: [], blockAllLinks: true } },
    { id: "r-words", kind: "blacklist", enabled: true, action: "timeout", timeoutSeconds: 600, params: { terms: ["spamwort", "buyfollowers", t("verkaufe", "freeviews")] } },
    { id: "r-repeat", kind: "repeat", enabled: true, action: "delete", params: { maxRepeats: 3, windowSeconds: 30 } },
    { id: "r-emotes", kind: "emotes", enabled: true, action: "delete", params: { maxEmotes: 10 } },
    { id: "r-length", kind: "length", enabled: false, action: "delete", params: { maxLength: 300 } },
  ]);

  // ── Befehle ─────────────────────────────────────────────────────────────────
  const cmd = db.prepare(
    "INSERT INTO commands (id, name, response, count, enabled, user_level, cooldown_seconds, origin, created_at_ms, updated_at_ms, timer_enabled, timer_interval_minutes, timer_min_chat_messages, timer_only_when_live) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
  );
  const commands = [
    ["discord", t("Komm auf unseren Discord: discord.gg/beispiel", "Join our Discord: discord.gg/example"), 214, 1, "everyone", 10, "custom", 0, 30, 5, 1],
    ["lurk", t("@{user} geht in den Lurk-Modus. Danke fürs Zuschauen!", "@{user} is lurking now. Thanks for watching!"), 96, 1, "everyone", 30, "builtin", 0, 30, 0, 0],
    ["followage", t("@{user} folgt seit {followage}.", "@{user} has followed for {followage}."), 63, 1, "everyone", 10, "builtin", 0, 30, 0, 0],
    ["uptime", t("Der Stream läuft seit {uptime}.", "The stream has been live for {uptime}."), 41, 1, "everyone", 10, "builtin", 0, 30, 0, 0],
    ["schedule", t("Streams: Mo, Mi, Fr ab 19 Uhr. Heute: {game}!", "Streams: Mon, Wed, Fri from 7 pm. Today: {game}!"), 58, 1, "everyone", 15, "custom", 0, 30, 0, 0],
    ["water", t("Zeit für einen Schluck Wasser, {user}!", "Time for a sip of water, {user}!"), 27, 1, "everyone", 20, "custom", 1, 45, 10, 1],
    ["so", t("Schaut bei {touser} vorbei: twitch.tv/{touser}", "Go check out {touser}: twitch.tv/{touser}"), 19, 1, "moderator", 0, "custom", 0, 30, 0, 0],
    ["roll", t("{user} würfelt eine {random}!", "{user} rolls a {random}!"), 133, 1, "everyone", 5, "custom", 0, 30, 0, 0],
  ];
  commands.forEach(([name, response, count, enabled, level, cooldown, origin, timer, interval, minChat, onlyLive], i) =>
    cmd.run(`cmd-${i}`, name, response, count, enabled, level, cooldown, origin, now - 20 * 86_400_000, now - i * 86_400_000, timer, interval, minChat, onlyLive),
  );
  db.prepare("INSERT INTO command_aliases (id, alias, command_id) VALUES (?,?,?)").run("al-1", "followzeit", "cmd-2");
  db.prepare("INSERT INTO quotes (id, number, text, added_by, game, created_at_ms) VALUES (?,?,?,?,?,?)").run(
    "q1", 1, t("Ein Kaktus braucht wenig Wasser, aber viel Geduld.", "A cactus needs little water but a lot of patience."), "MintMuffin", "Just Chatting", now - 7 * 86_400_000,
  );

  // ── Community ───────────────────────────────────────────────────────────────
  const viewers = [
    ["u1", "MintMuffin", 4820], ["u2", "PixelPanda", 3975], ["u3", "LunaLaunch", 3310], ["u4", "BitBard", 2760],
    ["u5", "NoodleNinja", 2415], ["u6", "SunnySam", 1890], ["u7", "OtterOtto", 1544], ["u8", "FrostyFox", 1203],
  ];
  const acc = db.prepare("INSERT INTO loyalty_accounts (user_id, display_name, points, earned_total, redeemed_total, updated_at_ms) VALUES (?,?,?,?,?,?)");
  viewers.forEach(([id, name, pts]) => acc.run(id, name, pts, pts + 600, 600, now));

  db.prepare("INSERT INTO giveaways (id, title, status, keyword, created_at_ms, subscribers_only) VALUES (?,?,?,?,?,0)").run(
    "gw1", t("Kaktus-Plüsch Verlosung", "Cactus plush giveaway"), "running", "!kaktus", now - 25 * MIN,
  );
  viewers.slice(0, 6).forEach(([id, name], i) =>
    db.prepare("INSERT INTO giveaway_entries (giveaway_id, user_id, display_name, entered_at_ms) VALUES (?,?,?,?)").run("gw1", id, name, now - (20 - i) * MIN),
  );
  db.prepare("INSERT INTO polls (id, question, status, created_at_ms, ends_at_ms) VALUES (?,?,?,?,?)").run(
    "p1", t("Welches Spiel als Nächstes?", "Which game next?"), "running", now - 3 * MIN, now + 4 * MIN,
  );
  [t("Aufbau-Spiel", "City builder"), t("Plattformer", "Platformer"), t("Rätsel", "Puzzle")].forEach((label, i) =>
    db.prepare("INSERT INTO poll_options (poll_id, idx, label) VALUES (?,?,?)").run("p1", i, label),
  );
  [0, 0, 0, 1, 1, 2, 0, 1, 0].forEach((opt, i) =>
    db.prepare("INSERT INTO poll_votes (poll_id, user_id, option_index, voted_at_ms) VALUES (?,?,?,?)").run("p1", `v${i}`, opt, now - 2 * MIN),
  );

  // ── Soundboard (ohne Dateien) ───────────────────────────────────────────────
  const sound = db.prepare("INSERT INTO sounds (id, name, path, volume, enabled, created_at_ms, category, duration_ms) VALUES (?,?,?,?,?,?,?,?)");
  [
    ["Airhorn", "airhorn.mp3", t("Klassiker", "Classics"), 2300], ["Applaus", "applause.mp3", t("Klassiker", "Classics"), 4100],
    ["Trommelwirbel", "drumroll.mp3", t("Klassiker", "Classics"), 3000], ["Sad Trombone", "trombone.mp3", t("Fails", "Fails"), 2600],
    ["Ding", "ding.mp3", t("Kurz", "Short"), 800], ["Whoosh", "whoosh.mp3", t("Kurz", "Short"), 1100],
  ].forEach(([name, file, cat, dur], i) => sound.run(`snd-${i}`, name, `/media/${file}`, 1, 1, now - i * 3_600_000, cat, dur));
  db.prepare("INSERT INTO reward_mappings (id, reward_id, reward_title, kind, sound_id, enabled, created_at_ms) VALUES (?,?,?,?,?,1,?)").run(
    "rm1", "reward-airhorn", "Airhorn", "sound", "snd-0", now,
  );

  // ── Song-Wünsche ────────────────────────────────────────────────────────────
  const sr = db.prepare("INSERT INTO songrequests (id, video_id, title, channel_title, requested_by, duration_sec, state, queued_at_ms) VALUES (?,?,?,?,?,?,?,?)");
  [
    ["Lofi Sunset Drive", "Chillhop Beispiel", "MintMuffin", 214, "playing"], ["Pixel Rain", "8-Bit Beispiel", "PixelPanda", 187, "queued"],
    ["Night Market", "Synthwave Beispiel", "LunaLaunch", 242, "queued"], ["Cactus Blues", "Acoustic Beispiel", "OtterOtto", 198, "queued"],
  ].forEach(([title, ch, by, dur, state], i) =>
    sr.run(`sr-${i}`, `demo${i}`, title, ch, JSON.stringify({ userId: `u${i + 1}`, displayName: by }), dur, state, now - (10 - i) * MIN),
  );

  // ── Aktionen und Zähler ─────────────────────────────────────────────────────
  const action = db.prepare(
    "INSERT INTO actions (id, name, enabled, trigger_json, conditions_json, steps_json, run_count, last_run_at_ms, created_at_ms, updated_at_ms) VALUES (?,?,?,?,?,?,?,?,?,?)",
  );
  const cond = (extra = {}) => JSON.stringify({ userLevel: "everyone", onlyWhenLive: false, chancePercent: 100, cooldownUserSeconds: 0, cooldownGlobalSeconds: 0, ...extra });
  action.run("act-1", t("Tod-Zähler", "Death counter"), 1, JSON.stringify({ kind: "command", name: t("tod", "death") }), cond({ cooldownGlobalSeconds: 5 }),
    JSON.stringify([{ type: "counter", name: "tode", op: "add", value: 1 }, { type: "chat", text: t("Tode heute: {counter:tode}", "Deaths today: {counter:tode}") }]), 41, now - 12 * MIN, now - 9 * 86_400_000, now);
  action.run("act-2", t("Bits-Dank", "Bits thank-you"), 1, JSON.stringify({ kind: "event", event: "bits", minAmount: 100 }), cond(),
    JSON.stringify([{ type: "sound", soundId: "snd-0" }, { type: "alert", alertKind: "bits", title: t("Danke {user}!", "Thanks {user}!"), message: "{amount} Bits" }, { type: "chat", text: t("Danke für {amount} Bits, {user}!", "Thanks for {amount} bits, {user}!") }]), 17, now - 9 * MIN, now - 8 * 86_400_000, now);
  action.run("act-3", t("Raid-Willkommen", "Raid welcome"), 1, JSON.stringify({ kind: "event", event: "raid", minAmount: 10 }), cond(),
    JSON.stringify([{ type: "obs-scene", scene: "Chatting" }, { type: "wait", seconds: 3 }, { type: "tts", text: t("Raid von {user} mit {amount} Zuschauern", "Raid from {user} with {amount} viewers") }]), 6, now - 14 * MIN, now - 7 * 86_400_000, now);
  action.run("act-4", t("Wasser-Erinnerung", "Water reminder"), 1, JSON.stringify({ kind: "timer", everyMinutes: 45, minChatMessages: 10, onlyWhenLive: true }), cond(),
    JSON.stringify([{ type: "chat", text: t("Zeit für einen Schluck Wasser!", "Time for a sip of water!") }]), 3, now - 30 * MIN, now - 6 * 86_400_000, now);
  action.run("act-5", t("Szene: Pause", "Scene: break"), 0, JSON.stringify({ kind: "manual" }), cond(),
    JSON.stringify([{ type: "obs-scene", scene: "Starting Soon" }, { type: "chat", text: t("Gleich geht es weiter!", "Back in a moment!") }]), 0, null, now - 5 * 86_400_000, now);
  db.prepare("INSERT INTO counters (name, value, updated_at_ms) VALUES (?,?,?)").run("tode", 7, now - 12 * MIN);
  db.prepare("INSERT INTO counters (name, value, updated_at_ms) VALUES (?,?,?)").run("runde", 3, now - 2 * 3_600_000);

  // ── Alerts: Standardtexte genügen; nichts zu seeden ────────────────────────
  db.prepare("INSERT INTO mod_log (id, at_ms, display_name, action, success) VALUES (?,?,?,?,1)").run("ml1", now - 12 * MIN, "SpamSally", "delete");
  db.prepare("INSERT INTO mod_log (id, at_ms, display_name, action, success) VALUES (?,?,?,?,1)").run("ml2", now - 40 * MIN, "LinkLarry", "timeout");
}

/**
 * Die App eröffnet beim Erkennen des Livestreams selbst eine neue Sitzung. Die Ereignisse der Sitzung
 * (Follower, Abos, Raids …) werden deshalb erst danach in diese Sitzung geschrieben — älteste zuerst,
 * weil die Aktivitätsliste nach der Zeile sortiert.
 */
export function seedSessionEvents(db, now = Date.now()) {
  const session = db.prepare("SELECT session_id FROM session_recap WHERE ended_at_ms IS NULL ORDER BY started_at_ms DESC LIMIT 1").get();
  if (!session) return false;
  const ev = db.prepare("INSERT INTO events (session_id, kind, payload, at_ms) VALUES (?,?,?,?)");
  const add = (minsAgo, kind, payload) => ev.run(session.session_id, kind, JSON.stringify({ kind, atMs: now - minsAgo * MIN, ...payload }), now - minsAgo * MIN);
  add(90, "follow", { userId: "u12", displayName: "QuietQuokka" });
  add(75, "reward-redemption", { rewardId: "reward-airhorn", rewardTitle: "Airhorn", userId: "u3" });
  add(58, "follow", { userId: "u11", displayName: "AmberArrow" });
  add(44, "giftsub", { userId: "u5", displayName: "NoodleNinja", count: 5 });
  add(31, "resub", { userId: "u1", displayName: "MintMuffin", months: 14 });
  add(22, "follow", { userId: "u10", displayName: "CozyComet" });
  add(14, "raid", { userId: "u20", displayName: "NightOwlNora", viewers: 38 });
  add(9, "bits", { userId: "u4", displayName: "BitBard", amount: 500 });
  add(5, "sub", { userId: "u2", displayName: "PixelPanda", tier: "1000" });
  add(2, "follow", { userId: "u9", displayName: "WillowWisp" });
  return true;
}

/**
 * Erfundene frühere Streams für die Statistik-Seite (Beispieldaten, wie alles in den Bildern):
 * drei beendete Sitzungen mit Ereignissen und Zuschauer-Stichproben im Minutentakt.
 */
export function seedStatistics(db, now = Date.now()) {
  const DAY = 24 * 3_600_000;
  const MINUTE = 60_000;
  const sess = db.prepare("INSERT INTO session_recap (session_id, started_at_ms, ended_at_ms) VALUES (?,?,?)");
  const ev = db.prepare("INSERT INTO events (session_id, kind, payload, at_ms) VALUES (?,?,?,?)");
  const smp = db.prepare("INSERT INTO viewer_samples (session_id, at_ms, viewers) VALUES (?,?,?)");
  const streams = [
    { id: "demo-s1", daysAgo: 2, minutes: 185, base: 120, bump: 80 },
    { id: "demo-s2", daysAgo: 5, minutes: 142, base: 90, bump: 40 },
    { id: "demo-s3", daysAgo: 9, minutes: 210, base: 150, bump: 110 },
  ];
  for (const [n, s] of streams.entries()) {
    const start = now - s.daysAgo * DAY;
    sess.run(s.id, start, start + s.minutes * MINUTE);
    for (let m = 0; m <= s.minutes; m += 1) {
      const wave = Math.sin((m / s.minutes) * Math.PI) * s.bump + Math.sin(m / 9 + n) * 6;
      smp.run(s.id, start + m * MINUTE, Math.max(5, Math.round(s.base * 0.4 + wave)));
    }
    const add = (min, kind, payload) => ev.run(s.id, kind, JSON.stringify({ kind, atMs: start + min * MINUTE, ...payload }), start + min * MINUTE);
    for (let i = 0; i < 6 + n * 2; i += 1) add(10 + i * 11, "follow", { userId: `f${n}${i}`, displayName: `Viewer${n}${i}` });
    for (let i = 0; i < 3 + n; i += 1) add(20 + i * 17, "sub", { userId: `s${n}${i}`, displayName: `Sub${n}${i}`, tier: "1000" });
    add(60, "giftsub", { userId: "g1", displayName: "NoodleNinja", count: 5 });
    add(75, "bits", { userId: "b1", displayName: "BitBard", amount: 500 + n * 250 });
    add(95, "raid", { userId: "r1", displayName: "NightOwlNora", viewers: 24 + n * 9 });
    for (let i = 0; i < 14 - n * 3; i += 1) add(5 + i * 8, "command-run", { commandId: "c1", commandName: i % 3 === 0 ? "!discord" : i % 3 === 1 ? "!uptime" : "!so" });
    for (let i = 0; i < 4; i += 1) add(30 + i * 20, "reward-redemption", { rewardId: "reward-airhorn", rewardTitle: i % 2 ? "Airhorn" : "Hydrate!", userId: "u3" });
    add(40, "song-played", { videoId: "v1", title: "Lofi Cactus Beats" });
  }
}
