/**
 * Erfundene Netzwerk-Antworten: Twitch (Helix, Validierung, IRC-Chat, EventSub) und der lokale Overlay-Gateway.
 * Alles andere im Netz wird blockiert, damit nie etwas Echtes geladen oder gesendet wird.
 */

import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { CHANNEL } from "./seed.mjs";

const SVG_EMOTE =
  '<svg xmlns="http://www.w3.org/2000/svg" width="28" height="28" viewBox="0 0 28 28"><circle cx="14" cy="14" r="13" fill="#f5c542"/><circle cx="9.5" cy="11.5" r="2" fill="#3b2f1c"/><circle cx="18.5" cy="11.5" r="2" fill="#3b2f1c"/><path d="M8 17c2 4 10 4 12 0" stroke="#3b2f1c" stroke-width="2" fill="none" stroke-linecap="round"/></svg>';

const json = (body, status = 200) => ({ status, contentType: "application/json", body: JSON.stringify(body), headers: { "access-control-allow-origin": "*" } });

export function chatScript(lang, now = Date.now()) {
  const de = lang === "de";
  const t = (a, b) => (de ? a : b);
  const lines = [
    ["MintMuffin", "u1", "#3CB371", "moderator/1,subscriber/12", t("Guten Abend zusammen! 🌵", "Good evening everyone! 🌵"), "25:0-4"],
    ["PixelPanda", "u2", "#FF69B4", "subscriber/6", t("Die neue Szene sieht mega aus", "That new scene looks amazing"), ""],
    ["LunaLaunch", "u3", "#9370DB", "vip/1", "!followage", ""],
    ["NoodleNinja", "u5", "#FF8C00", "subscriber/3", t("Kann jemand den Discord-Link posten?", "Can someone post the Discord link?"), ""],
    ["SunnySam", "u6", "#1E90FF", "", "!discord", ""],
    ["OtterOtto", "u7", "#20B2AA", "subscriber/1", t("Der Song gerade ist ein Ohrwurm", "This song is such an earworm"), ""],
    ["FrostyFox", "u8", "#00CED1", "", t("Ich bin jetzt im Lurk 😴", "Going into lurk mode 😴"), ""],
    ["BitBard", "u4", "#DAA520", "bits/1000,subscriber/9", t("500 Bits für den nächsten Kaktus!", "500 bits for the next cactus!"), ""],
    ["WillowWisp", "u9", "#8A2BE2", "", t("Hi! Erster Besuch hier, gefällt mir", "Hi! First time here, loving it"), ""],
    ["PixelPanda", "u2", "#FF69B4", "subscriber/6", "!uptime", ""],
    ["MintMuffin", "u1", "#3CB371", "moderator/1,subscriber/12", t("Willkommen, WillowWisp!", "Welcome, WillowWisp!"), ""],
  ];
  return lines.map(([name, id, color, badges, text, emotes], i) => {
    const ts = now - (lines.length - i) * 18_000;
    const tags = `badge-info=;badges=${badges};color=${color};display-name=${name};emotes=${emotes};id=demo-msg-${i};mod=${badges.includes("moderator") ? 1 : 0};room-id=${CHANNEL.id};tmi-sent-ts=${ts};user-id=${id}`;
    return `@${tags} :${name.toLowerCase()}!${name.toLowerCase()}@${name.toLowerCase()}.tmi.twitch.tv PRIVMSG #${CHANNEL.login} :${text}`;
  });
}

function helix(url, now) {
  const p = url.pathname.replace(/^\/helix\//, "");
  const started = new Date(now - (2 * 3_600_000 + 14 * 60_000)).toISOString();
  switch (p) {
    case "users":
      return { data: [{ id: CHANNEL.id, login: CHANNEL.login, display_name: CHANNEL.displayName, profile_image_url: "", created_at: "2021-03-01T12:00:00Z" }] };
    case "streams":
      return { data: [{ id: "demo-stream", user_id: CHANNEL.id, user_login: CHANNEL.login, user_name: CHANNEL.displayName, game_id: "509658", game_name: "Just Chatting", type: "live", title: "Cozy Cactus Corner — Chill & Plaudern", viewer_count: 247, started_at: started, language: "de", thumbnail_url: "", tags: [] }] };
    case "channels":
      return { data: [{ broadcaster_id: CHANNEL.id, broadcaster_login: CHANNEL.login, broadcaster_name: CHANNEL.displayName, game_id: "509658", game_name: "Just Chatting", title: "Cozy Cactus Corner — Chill & Plaudern", tags: ["Deutsch", "Chill"] }] };
    case "channels/followers":
      return { total: 842, data: [] };
    case "eventsub/subscriptions":
      return { data: [{ id: "sub-demo", status: "enabled" }], total: 1, total_cost: 0, max_total_cost: 10 };
    case "channel_points/custom_rewards":
      return { data: [{ id: "reward-airhorn", title: "Airhorn", cost: 300, is_enabled: true }] };
    case "chat/settings":
      return { data: [{ slow_mode: false, follower_mode: false, subscriber_mode: false, emote_mode: false, unique_chat_mode: false }] };
    case "moderation/shield_mode":
      return { data: [{ is_active: false }] };
    case "moderation/automod/settings":
      return { data: [{ overall_level: 1 }] };
    default:
      return { data: [] };
  }
}

export async function installNetwork(context, { lang, overlaysDir, devOrigin }) {
  const now = Date.now();

  await context.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    const origin = url.origin;
    if (origin === devOrigin || url.protocol === "data:" || url.protocol === "blob:") return route.continue();

    if (url.hostname === "id.twitch.tv") {
      return route.fulfill(json({ client_id: "demo-client-id", login: CHANNEL.login, user_id: CHANNEL.id, expires_in: 14000, scopes: ["chat:read", "chat:edit", "moderator:read:followers", "channel:read:redemptions", "moderator:manage:chat_messages", "moderator:manage:banned_users", "channel:manage:polls", "channel:manage:predictions", "clips:edit", "moderator:manage:shoutouts"] }));
    }
    if (url.hostname === "api.twitch.tv") return route.fulfill(json(helix(url, now)));
    if (url.hostname === "static-cdn.jtvnw.net") return route.fulfill({ status: 200, contentType: "image/svg+xml", body: SVG_EMOTE });
    if (/(7tv\.io|betterttv\.net|7tv\.app)$/.test(url.hostname)) return route.fulfill(json({}));

    if (url.hostname === "127.0.0.1" && url.port === "18455") {
      const parts = url.pathname.split("/").filter(Boolean);
      if (parts[0] === "overlay" && parts[1]) return serve(route, path.join(overlaysDir, `${parts[1]}.html`), "text/html; charset=utf-8");
      if (parts[0] === "shared" && parts[1]) return serve(route, path.join(overlaysDir, "shared", parts[1]), parts[1].endsWith(".css") ? "text/css" : "text/javascript");
      if (parts[0] === "api" && parts[1] === "state") return route.fulfill(json({ route: parts[2], generation: 1, updatedAtMs: now, data: {} }));
      return route.fulfill(json({}));
    }
    return route.abort();
  });

  await context.routeWebSocket(/irc-ws\.chat\.twitch\.tv/, (ws) => {
    ws.onMessage((raw) => {
      if (typeof raw === "string" && raw.startsWith("JOIN #")) {
        ws.send(`:${CHANNEL.login}!${CHANNEL.login}@${CHANNEL.login}.tmi.twitch.tv JOIN #${CHANNEL.login}\r\n`);
        ws.send(`@badge-info=;badges=broadcaster/1;color=#2E8B57;display-name=${CHANNEL.displayName};emote-sets=0;user-id=${CHANNEL.id} :tmi.twitch.tv GLOBALUSERSTATE\r\n`);
        chatScript(lang).forEach((line, i) => setTimeout(() => ws.send(`${line}\r\n`), 60 + i * 40));
      }
    });
  });

  await context.routeWebSocket(/eventsub\.wss\.twitch\.tv/, (ws) => {
    ws.send(JSON.stringify({
      metadata: { message_id: "welcome-1", message_type: "session_welcome", message_timestamp: new Date().toISOString() },
      payload: { session: { id: "demo-session", status: "connected", keepalive_timeout_seconds: 600, reconnect_url: null, connected_at: new Date().toISOString() } },
    }));
  });
}

const OBS_REPLIES = {
  GetVersion: { obsVersion: "31.0.0", obsWebSocketVersion: "5.5.4", rpcVersion: 1, availableRequests: [] },
  GetStats: { cpuUsage: 6.2, memoryUsage: 812.4, availableDiskSpace: 512000, activeFps: 60, averageFrameRenderTime: 2.1, renderSkippedFrames: 0, renderTotalFrames: 432000, outputSkippedFrames: 3, outputTotalFrames: 431990 },
  GetSceneList: { currentProgramSceneName: "Gameplay", currentPreviewSceneName: null, scenes: [{ sceneName: "Starting Soon", sceneIndex: 2 }, { sceneName: "Chatting", sceneIndex: 1 }, { sceneName: "Gameplay", sceneIndex: 0 }] },
  GetInputList: { inputs: [] },
  GetReplayBufferStatus: { outputActive: true },
};

/** Minimaler obs-websocket-5-Server: Handshake ohne Passwort, feste Antworten auf die Abfragen der App. */
export async function installObs(context) {
  await context.routeWebSocket(/(127\.0\.0\.1|localhost):4455/, (ws) => {
    ws.send(JSON.stringify({ op: 0, d: { obsWebSocketVersion: "5.5.4", rpcVersion: 1 } }));
    ws.onMessage((raw) => {
      let msg;
      try { msg = JSON.parse(String(raw)); } catch { return; }
      if (msg.op === 1) ws.send(JSON.stringify({ op: 2, d: { negotiatedRpcVersion: 1 } }));
      if (msg.op === 6) {
        const { requestType, requestId } = msg.d;
        ws.send(JSON.stringify({ op: 7, d: { requestType, requestId, requestStatus: { result: true, code: 100 }, responseData: OBS_REPLIES[requestType] ?? {} } }));
      }
    });
  });
}

function serve(route, file, contentType) {
  if (!existsSync(file)) return route.fulfill({ status: 404, body: "not found" });
  return route.fulfill({ status: 200, contentType, body: readFileSync(file) });
}
