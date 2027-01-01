/**
 * CactusStreamBot V3 — gemeinsame Overlay-Runtime (§15, CONVENTIONS §4.8).
 *
 * Wird als defer-Skript geladen und definiert window.CactusOverlay SOFORT bei
 * der Ausführung. Reihenfolge-Garantie: Die Inline-Skripte der Seiten
 * registrieren ihren DOMContentLoaded-Listener bereits während des Parsens
 * und weisen darin nur `onState` zu; dieses Skript läuft als defer-Skript
 * VOR DOMContentLoaded und startet das Polling in seinem EIGENEN
 * DOMContentLoaded-Listener — der kommt nach dem Listener der Seite, also
 * ist `onState` gesetzt, bevor der erste Envelope eintrifft.
 *
 * Regeln (verbindlich):
 * - Polling von /api/state/{route} mit Backoff (1s → 15s, Reset bei Erfolg) —
 *   bewusst KEIN SSE (§4.7.1: eingefrorene Dep-Liste; §4.8: Polling+Backoff).
 * - Generation-Guard: envelope.generation <= zuletzt gesehen → ignorieren;
 *   die Generation wird NUR konsumiert, wenn onState gesetzt ist (sonst
 *   bleibt der Envelope pending und wird im nächsten Tick erneut geholt).
 * - Ausschließlich textContent/createElement — NIE innerHTML.
 * - Token werden niemals geloggt.
 * - route "remote" hat keinen eigenen Zustand (Fernbedienung) → kein Polling.
 * - URL-Parameter werden gegen einen Spec je Route geprüft. Ungültige Werte
 *   fallen auf den Default zurück und stehen SICHTBAR in #cactus-params —
 *   nie still kippen (§06). Der Spec ist der ES5-Spiegel von
 *   packages/contracts/src/overlay-params.ts; ein Paritätstest vergleicht beide.
 */
(function () {
  "use strict";

  var DEFAULT_INTERVAL_MS = 1500;
  var BACKOFF_START_MS = 1000;
  var BACKOFF_MAX_MS = 15000;

  /* ── Parameter-Spec (Spiegel von @cactus/contracts overlay-params.ts) ── */

  var OVERLAY_THEMES = ["cactus-neon", "cactus-soft", "cactus-retro", "cactus-glass", "cactus-minimal", "cactus-broadcast", "cactus-seasonal"];
  var OVERLAY_SEASONS = ["spring", "summer", "autumn", "winter"];
  var OVERLAY_POSITIONS = [
    "top-left", "top-center", "top-right",
    "center-left", "center", "center-right",
    "bottom-left", "bottom-center", "bottom-right"
  ];
  var OVERLAY_ACCENTS = ["mint", "rosa", "blau", "gelb", "lila"];
  var OVERLAY_ACCENT_HEX = {
    mint: "#5eead4", rosa: "#f9a8d4", blau: "#93c5fd", gelb: "#fcd34d", lila: "#c4b5fd"
  };
  var OVERLAY_ACCENT_MIN_LUMINANCE = 0.22;
  var OVERLAY_DURATION_MIN_MS = 1000;
  var OVERLAY_DURATION_MAX_MS = 60000;
  var OVERLAY_SCALE_MIN = 0.5;
  var OVERLAY_SCALE_MAX = 2.5;

  var THEME_SPEC = { kind: "enum", values: OVERLAY_THEMES, default: "cactus-neon" };
  var SEASON_SPEC = { kind: "enum", values: OVERLAY_SEASONS, default: "spring" };
  var DURATION_SPEC = {
    kind: "int", min: OVERLAY_DURATION_MIN_MS, max: OVERLAY_DURATION_MAX_MS, default: "8000"
  };
  var SCALE_SPEC = { kind: "float", min: OVERLAY_SCALE_MIN, max: OVERLAY_SCALE_MAX, default: "1" };
  var POSITION_SPEC = { kind: "enum", values: OVERLAY_POSITIONS, default: "center" };
  var ACCENT_SPEC = { kind: "accent", default: "mint" };

  var ROUTE_DEFAULT_THEME = {
    "alerts": "cactus-neon",
    "channel-points": "cactus-neon",
    "emote-gigantify": "cactus-neon",
    "song-queue": "cactus-glass",
    "stream-info": "cactus-glass",
    "session-recap": "cactus-glass",
    "shoutout": "cactus-soft",
    "raid-outgoing": "cactus-soft",
    "community": "cactus-soft",
    "kofi": "cactus-soft",
    "goals": "cactus-broadcast",
    "subathon": "cactus-broadcast",
    "poll-prediction": "cactus-broadcast",
    "commercial-break": "cactus-broadcast",
    "hype-train": "cactus-soft",
    "clip-replay": "cactus-broadcast",
    "audio-visualizer": "cactus-broadcast",
    "fusion-chat": "cactus-minimal"
  };

  function coreParams(defaultTheme) {
    return {
      theme: { kind: "enum", values: OVERLAY_THEMES, default: defaultTheme || THEME_SPEC.default },
      duration: DURATION_SPEC,
      scale: SCALE_SPEC,
      position: POSITION_SPEC,
      accent: ACCENT_SPEC
    };
  }

  function withSeasonAndMode(routeKey, modeValues, modeDefault) {
    var params = coreParams(ROUTE_DEFAULT_THEME[routeKey]);
    params.season = SEASON_SPEC;
    params.mode = { kind: "enum", values: modeValues, default: modeDefault };
    return params;
  }

  /** Ton an/aus für Quellen mit eigener Audioausgabe (Spiegel von overlay-params.ts). */
  function withSound(params) {
    params.sound = { kind: "enum", values: ["on", "off"], default: "on" };
    return params;
  }

  function visualParams(routeKey) {
    var params = coreParams(ROUTE_DEFAULT_THEME[routeKey]);
    params.season = SEASON_SPEC;
    return params;
  }

  /** Visuelle Overlays nutzen das einheitliche 7-Theme-Studio-System; `audio` bleibt ohne Spec. */
  var OVERLAY_ROUTE_PARAMS = {
    "alerts": withSound(visualParams("alerts")),
    "song-queue": withSeasonAndMode("song-queue", ["full", "current-only"], "full"),
    "community": withSeasonAndMode("community", ["feed", "compact"], "feed"),
    "session-recap": withSeasonAndMode("session-recap", ["grid", "list"], "grid"),
    "channel-points": visualParams("channel-points"),
    "shoutout": visualParams("shoutout"),
    "raid-outgoing": visualParams("raid-outgoing"),
    "commercial-break": visualParams("commercial-break"),
    "hype-train": withSound(visualParams("hype-train")),
    "stream-info": visualParams("stream-info"),
    "clip-replay": visualParams("clip-replay"),
    "subathon": visualParams("subathon"),
    "goals": visualParams("goals"),
    "poll-prediction": visualParams("poll-prediction"),
    "fusion-chat": visualParams("fusion-chat"),
    "audio-visualizer": visualParams("audio-visualizer"),
    "emote-gigantify": visualParams("emote-gigantify"),
    "kofi": visualParams("kofi")
  };

  var HEX_COLOR_RE = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/;

  function linearChannel(value) {
    var c = value / 255;
    return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  }

  /** Relative Leuchtdichte (WCAG 2.x) — gleiche Rechnung wie im Kontrastaudit. */
  function hexLuminance(hex) {
    if (!HEX_COLOR_RE.test(hex)) {
      return null;
    }
    var body = hex.slice(1);
    var full = body.length === 3
      ? body.charAt(0) + body.charAt(0) + body.charAt(1) + body.charAt(1) + body.charAt(2) + body.charAt(2)
      : body;
    return 0.2126 * linearChannel(parseInt(full.slice(0, 2), 16)) +
      0.7152 * linearChannel(parseInt(full.slice(2, 4), 16)) +
      0.0722 * linearChannel(parseInt(full.slice(4, 6), 16));
  }

  /** Preset-Name oder lesbare Hexfarbe; zu dunkel/unlesbar → null. */
  function resolveAccentHex(value) {
    var preset = OVERLAY_ACCENTS.indexOf(value) >= 0 ? OVERLAY_ACCENT_HEX[value] : value;
    var luminance = hexLuminance(preset);
    if (luminance === null || luminance < OVERLAY_ACCENT_MIN_LUMINANCE) {
      return null;
    }
    return preset;
  }

  /**
   * Prüft die Query gegen den Routen-Spec. Rückgabe:
   * {values: effektive Werte inkl. Defaults, issues: [{key,value,reason,fallback}]}
   */
  function parseParams(targetRoute, search) {
    var spec = OVERLAY_ROUTE_PARAMS[targetRoute] || {};
    var query = new URLSearchParams(search || "");
    var values = {};
    var issues = [];
    var key;
    for (key in spec) {
      if (Object.prototype.hasOwnProperty.call(spec, key)) {
        values[key] = spec[key].default;
      }
    }

    // Eingabe-Reihenfolge der URL bewahren (deterministische Meldungstexte).
    var seen = [];
    query.forEach(function (_v, name) {
      if (seen.indexOf(name) < 0) {
        seen.push(name);
      }
    });

    seen.forEach(function (name) {
      if (name === "token") {
        return; // Pairing-Material, kein Darstellungsparameter
      }
      var raw = query.get(name);
      var value = raw === null ? "" : String(raw).trim();
      var rule = Object.prototype.hasOwnProperty.call(spec, name) ? spec[name] : null;
      if (rule === null) {
        issues.push({ key: name, value: value, reason: "unknown-param", fallback: "" });
        return;
      }
      function reject(reason) {
        issues.push({ key: name, value: value, reason: reason, fallback: rule.default });
      }
      if (value === "") {
        reject(rule.kind === "enum" ? "not-in-list" : rule.kind === "accent" ? "bad-color" : "not-a-number");
        return;
      }
      if (rule.kind === "enum") {
        if (rule.values.indexOf(value) < 0) {
          reject("not-in-list");
          return;
        }
        values[name] = value;
        return;
      }
      if (rule.kind === "int" || rule.kind === "float") {
        var pattern = rule.kind === "int" ? /^[+-]?\d+$/ : /^[+-]?(?:\d+\.?\d*|\.\d+)$/;
        if (!pattern.test(value)) {
          reject("not-a-number");
          return;
        }
        var num = Number(value);
        if (!isFinite(num) || num < rule.min || num > rule.max) {
          reject("out-of-range");
          return;
        }
        values[name] = String(num);
        return;
      }
      if (rule.kind === "accent") {
        var lower = value.toLowerCase();
        var hex = resolveAccentHex(lower);
        if (hex === null) {
          reject(HEX_COLOR_RE.test(lower) || OVERLAY_ACCENTS.indexOf(lower) >= 0 ? "too-dark" : "bad-color");
          return;
        }
        values[name] = lower;
      }
    });

    return { values: values, issues: issues };
  }

  // Route = letztes Pfadsegment ohne ".html" ("remote" bleibt "remote").
  var pathParts = window.location.pathname.split("/");
  var lastSegment = pathParts.length > 0 ? pathParts[pathParts.length - 1] : "";
  var route = lastSegment.replace(/\.html$/, "");

  // Token NUR aus der Pairing-URL (?token=…) — niemals aus anderen Quellen.
  var token = new URLSearchParams(window.location.search).get("token") || "";

  // Parameter SOFORT auswerten: die Seiten lesen `params` in ihrem eigenen
  // DOMContentLoaded-Listener, der vor dem Boot-Listener dieses Skripts läuft.
  var parsed = parseParams(route, window.location.search);

  /** Die Karte der Seite (jedes Overlay hat genau eine). */
  function mainCard() {
    return document.querySelector(".cactus-card");
  }

  /**
   * Leerlauf = unsichtbar: eine Karte ohne Inhalt steht nicht im Stream. Platzhaltertexte wie
   * „Waiting for …“ gibt es dafür nicht mehr; die App-Vorschau zeigt Beispieldaten.
   */
  function setActive(active, el) {
    var card = el || mainCard();
    if (!card) {
      return;
    }
    if (active) {
      card.removeAttribute("hidden");
    } else {
      card.setAttribute("hidden", "");
    }
  }

  var fitted = null;

  function applyFit() {
    var card = fitted;
    if (!card || card.hasAttribute("hidden")) {
      return;
    }
    card.style.zoom = "";
    var cardStyle = window.getComputedStyle(card);
    var bodyStyle = window.getComputedStyle(document.body);
    // Was um die Karte liegt (Außenabstand, Innenabstand der Seite), steht ihr nicht zur Verfügung.
    var around = [cardStyle.marginTop, cardStyle.marginBottom, bodyStyle.paddingTop, bodyStyle.paddingBottom]
      .reduce(function (sum, value) { return sum + (parseFloat(value) || 0); }, 0);
    var available = window.innerHeight - around;
    if (available > 0 && card.offsetHeight > available) {
      card.style.zoom = String(available / card.offsetHeight);
    }
  }

  /**
   * Verkleinert die Karte, bis sie in die Höhe der Browserquelle passt, statt sie unten abzuschneiden (viele Ziele
   * oder Antworten). Gilt auch, wenn die Quelle später in OBS ihre Größe ändert.
   */
  function fit(el) {
    if (fitted === null) {
      window.addEventListener("resize", applyFit);
    }
    fitted = el || mainCard();
    applyFit();
  }

  var flashTimer = null;

  /**
   * Ereignis-Overlays (Shoutout, Raid, Ko-fi): die Karte für `ms` zeigen, danach ausblenden. Ein Ereignis,
   * das beim Laden der Quelle schon älter ist (OBS-Szene neu geladen), wird nicht wiederholt. In der
   * Design-Vorschau bleibt die Karte stehen.
   */
  function flash(hasContent, envelope, ms, el) {
    var card = el || mainCard();
    if (!card) {
      return;
    }
    if (flashTimer !== null) {
      window.clearTimeout(flashTimer);
      flashTimer = null;
    }
    if (!hasContent) {
      setActive(false, card);
      return;
    }
    if (designPreview) {
      setActive(true, card);
      return;
    }
    var updatedAt = envelope && typeof envelope.updatedAtMs === "number" ? envelope.updatedAtMs : null;
    var age = updatedAt === null ? 0 : Math.max(0, Date.now() - updatedAt);
    if (age > ms) {
      setActive(false, card);
      return;
    }
    setActive(true, card);
    flashTimer = window.setTimeout(function () {
      setActive(false, card);
      flashTimer = null;
    }, Math.max(500, ms - age));
  }

  var api = {
    route: route,
    token: token,
    /** Effektive Werte inkl. Defaults (nie undefined für erlaubte Schlüssel). */
    params: parsed.values,
    /** Ungültige/verworfene Eingaben — sichtbar gemeldet, nie still kippen. */
    paramIssues: parsed.issues,
    onState: null,
    start: start,
    stop: stop,
    fetchState: fetchState,
    postControl: postControl,
    setText: setText,
    clear: clear,
    make: make,
    setActive: setActive,
    fit: fit,
    flash: flash,
    parseParams: parseParams,
    applyParams: applyParams,
    resolveAccentHex: resolveAccentHex
  };
  // SOFORT definieren (siehe Header-Kommentar zur DCL-Reihenfolge).
  window.CactusOverlay = api;

  var lastSeenGeneration = null;
  var pollTimer = null;
  var baseIntervalMs = DEFAULT_INTERVAL_MS;
  var backoffMs = BACKOFF_START_MS;
  var running = false;

  function setStatus(message, state) {
    var el = document.getElementById("cactus-status");
    if (!el) {
      return;
    }
    if (el.textContent !== message) {
      el.textContent = message; // NIE innerHTML
    }
    el.dataset.state = state;
  }

  /** Klartext je Verwerfungsgrund — englisch wie die übrigen Overlay-Texte. */
  var ISSUE_TEXT = {
    "unknown-param": "not supported on this overlay",
    "not-a-number": "is not a number",
    "out-of-range": "is out of range",
    "not-in-list": "is not an allowed value",
    "bad-color": "is not a colour (#rgb or #rrggbb)",
    "too-dark": "is too dark to read on the overlay",
    "needs-seasonal-theme": "only applies with theme=cactus-seasonal"
  };

  function issueText(issue) {
    var reason = ISSUE_TEXT[issue.reason] || "was rejected";
    var head = issue.key + '="' + issue.value + '" ' + reason;
    return issue.fallback ? head + " — using " + issue.fallback : head + " — ignored";
  }

  /**
   * Meldet verworfene Parameter SICHTBAR in einem eigenen Kanal (#cactus-params),
   * damit sie die Gateway-Fehlerzeile (#cactus-status) nicht überschreiben.
   * Ausschließlich textContent — die Werte stammen aus der URL (§06/§15).
   */
  function reportParamIssues(issues) {
    var el = document.getElementById("cactus-params");
    if (!el) {
      return;
    }
    if (!issues || issues.length === 0) {
      setText(el, "");
      return;
    }
    var lines = [];
    for (var i = 0; i < issues.length; i += 1) {
      lines.push(issueText(issues[i]));
    }
    setText(el, "URL parameter: " + lines.join(" · "));
  }

  /**
   * Schreibt die gültigen Werte ins Dokument. Nur Attribute mit Werten aus dem
   * Spec (Enum/geprüfte Zahl/geprüfte Farbe) — kein Rohstring aus der URL landet
   * in einem Attribut oder einer Style-Deklaration.
   *
   * Routen ohne Spec (nicht umgestellt) bekommen NICHTS gesetzt: ihr Aussehen
   * bleibt byte-gleich zum Stand vor dem Parameter-System.
   */
  function applyParams(values, issues) {
    var root = document.documentElement;
    reportParamIssues(issues);
    if (!OVERLAY_ROUTE_PARAMS[route]) {
      return;
    }
    root.setAttribute("data-theme", values.theme);
    root.setAttribute("data-position", values.position);
    root.setAttribute("data-scale", values.scale);
    root.style.setProperty("--cactus-scale", values.scale);
    root.style.setProperty("--cactus-duration-ms", values.duration + "ms");

    // Saison wirkt nur im Saison-Theme. Eine ausdrücklich gesetzte Saison auf
    // einem anderen Theme bekommt einen eigenen Hinweis — sie tut sonst
    // kommentarlos nichts (§06). Der Default gilt als "nicht gesetzt".
    var seasonGiven = new URLSearchParams(window.location.search).has("season");
    if (values.theme === "cactus-seasonal") {
      root.setAttribute("data-season", values.season);
    } else {
      root.removeAttribute("data-season");
      if (seasonGiven && values.season !== SEASON_SPEC.default) {
        reportParamIssues((issues || []).concat([{
          key: "season",
          value: values.season,
          reason: "needs-seasonal-theme",
          fallback: ""
        }]));
      }
    }

    // Akzent: Preset setzt die CSS-Regel, freie Hexfarbe inline. Die Textrolle
    // bekommt denselben Wert — resolveAccentHex hat die Lesbarkeit geprüft.
    // Ohne ?accent= gilt die Eigenfarbe des Themes (Soft Lavendel, Retro Bernstein, Saison …). Ein
    // Preset überschreibt sie nur, wenn es ausdrücklich in der URL steht.
    var accent = values.accent;
    var accentGiven = new URLSearchParams(window.location.search).has("accent");
    if (!accentGiven) {
      root.removeAttribute("data-accent");
      root.style.removeProperty("--cactus-accent");
      root.style.removeProperty("--cactus-accent-text");
    } else if (OVERLAY_ACCENTS.indexOf(accent) >= 0) {
      root.setAttribute("data-accent", accent);
      root.style.removeProperty("--cactus-accent");
      root.style.removeProperty("--cactus-accent-text");
    } else {
      root.removeAttribute("data-accent");
      var hex = resolveAccentHex(accent);
      if (hex !== null) {
        root.style.setProperty("--cactus-accent", hex);
        root.style.setProperty("--cactus-accent-text", hex);
      }
    }
  }

  function stateUrl(targetRoute) {
    return "/api/state/" + encodeURIComponent(targetRoute || route);
  }

  function controlUrl(targetRoute) {
    return "/api/control/" + encodeURIComponent(targetRoute || route);
  }

  function authHeaders(extra) {
    var headers = extra || {};
    if (token) {
      headers["X-Cactus-Token"] = token;
    }
    return headers;
  }

  function errorMessageFromBody(body) {
    try {
      var parsed = JSON.parse(body);
      if (parsed && typeof parsed.error === "string" && parsed.error) {
        return parsed.error;
      }
    } catch (e) {
      // Rohtext behalten — ehrliche Meldung statt Raterei.
    }
    return String(body).slice(0, 200);
  }

  /** GET /api/state/{targetRoute||route} → Envelope oder Error (ehrlich). */
  function fetchState(targetRoute) {
    return fetch(stateUrl(targetRoute), { headers: authHeaders() }).then(function (res) {
      if (!res.ok) {
        return res.text().then(function (body) {
          throw new Error("HTTP " + res.status + ": " + errorMessageFromBody(body));
        });
      }
      return res.json();
    });
  }

  /** POST /api/control/{targetRoute||route} mit JSON-Body → Envelope oder Error. */
  function postControl(data, targetRoute) {
    return fetch(controlUrl(targetRoute), {
      method: "POST",
      headers: authHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify(data)
    }).then(function (res) {
      if (!res.ok) {
        return res.text().then(function (body) {
          throw new Error("HTTP " + res.status + ": " + errorMessageFromBody(body));
        });
      }
      return res.json();
    });
  }

  /** textContent nur bei echter Änderung setzen (Flackern vermeiden). */
  function setText(el, text) {
    if (!el) {
      return;
    }
    var next = text == null ? "" : String(text);
    if (el.textContent !== next) {
      el.textContent = next;
    }
  }

  function clear(el) {
    if (!el) {
      return;
    }
    while (el.firstChild) {
      el.removeChild(el.firstChild);
    }
  }

  function make(tag, className, text) {
    var el = document.createElement(tag);
    if (className) {
      el.className = className;
    }
    if (text != null) {
      el.textContent = String(text);
    }
    return el;
  }

  var lastSeenUpdatedAtMs = null;

  function handleEnvelope(envelope) {
    // Generation-Guard: alte Zustände dürfen neuere nicht überschreiben. Ein Neustart der App setzt den Zähler
    // des Gateways zurück, die offene Browserquelle kennt aber noch den alten, höheren Stand. Ein Zustand mit
    // niedrigerer (oder gleicher) Nummer, der NEUER ist (späterer Zeitstempel), ist deshalb kein verspäteter
    // alter, sondern ein neuer Zustand nach dem Neustart — sonst bliebe die Quelle bis zum Neuladen stumm.
    if (
      typeof envelope.generation === "number" &&
      lastSeenGeneration !== null &&
      envelope.generation <= lastSeenGeneration
    ) {
      var newerThanSeen =
        typeof envelope.updatedAtMs === "number" &&
        lastSeenUpdatedAtMs !== null &&
        envelope.updatedAtMs > lastSeenUpdatedAtMs;
      if (!newerThanSeen) {
        return;
      }
    }
    if (typeof api.onState !== "function") {
      // Pending: Generation NICHT konsumieren — der nächste Tick liefert
      // den Envelope erneut, sobald die Seite onState gesetzt hat.
      return;
    }
    if (typeof envelope.generation === "number") {
      lastSeenGeneration = envelope.generation;
      lastSeenUpdatedAtMs = typeof envelope.updatedAtMs === "number" ? envelope.updatedAtMs : null;
    }
    setStatus("", "ok");
    try {
      api.onState(envelope.data, envelope);
    } catch (err) {
      setStatus("render error: " + (err && err.message ? err.message : String(err)), "error");
    }
  }

  function schedule(delayMs) {
    pollTimer = window.setTimeout(tick, delayMs);
  }

  function tick() {
    if (!running) {
      return;
    }
    fetch(stateUrl(), { headers: authHeaders() })
      .then(function (res) {
        // 404 auf /api/state = „noch nichts veröffentlicht" (z. B. seit dem
        // App-Start kein Alert). Die Seite selbst kam nur mit gültigem Token
        // und bekannter Route — das ist Leerlauf, kein Fehler. Vorher stand
        // hier rot „Gateway: HTTP 404" (Befund Generalprobe 16.11.2026).
        if (!res.ok) {
          // Consume even idle/error responses instead of retaining unread streams.
          return res.text().then(function () {
            if (res.status === 404) return null;
            throw new Error("HTTP " + res.status);
          });
        }
        return res.json();
      })
      .then(function (envelope) {
        backoffMs = BACKOFF_START_MS; // Reset bei Erfolg
        if (envelope === null) {
          setStatus("", "ok");
        }
        if (envelope && typeof envelope === "object") {
          handleEnvelope(envelope);
        }
        if (running) {
          schedule(baseIntervalMs);
        }
      })
      .catch(function (err) {
        var message = err && err.message ? err.message : String(err);
        if (message.indexOf("HTTP ") === 0) {
          setStatus("Gateway: " + message, "error");
        } else {
          setStatus("Waiting for gateway…", "error");
        }
        backoffMs = Math.min(backoffMs * 2, BACKOFF_MAX_MS);
        if (running) {
          schedule(backoffMs);
        }
      });
  }

  /** Polling starten (idempotent). Ohne Token: ehrliche Meldung, kein Polling. */
  function start(intervalMs) {
    if (typeof intervalMs === "number" && intervalMs > 0) {
      baseIntervalMs = intervalMs;
    }
    if (!token) {
      setStatus("No token in URL — open this overlay via pairing in the app", "error");
      return;
    }
    if (designPreview || route === "remote") {
      // Fernbedienungs-Seite ohne eigenen Zustand — nutzt fetchState/
      // postControl explizit, kein automatisches Polling.
      return;
    }
    if (running) {
      return;
    }
    running = true;
    backoffMs = BACKOFF_START_MS;
    tick();
  }

  function stop() {
    running = false;
    if (pollTimer !== null) {
      window.clearTimeout(pollTimer);
      pollTimer = null;
    }
  }

  // Local demonstration data never enters the gateway or a live OBS feed.
  var designSamples = {
    "song-queue": { queue: [
      { title: "Acoustic Session", channelTitle: "Cactus Studio", videoId: "M7lc1UVf-VE", state: "playing", durationSec: 180, positionSec: 64 },
      { title: "Evening Request", channelTitle: "Cactus Studio", state: "queued" }
    ] },
    "alerts": { type: "test-alert", kind: "follow", title: "New follow", message: "CactusViewer" },
    "channel-points": { feed: [{ user: "CactusViewer", title: "Hydrate!", message: "Time for a break" }] },
    "shoutout": { displayName: "CactusViewer", message: "Thanks for stopping by!" },
    "stream-info": { title: "Evening stream", game: "Just Chatting", viewers: 42 },
    "raid-outgoing": { target: "CactusViewer", viewers: 42 },
    "kofi": { type: "donation", from: "CactusViewer", amount: "5.00 EUR", text: "Keep it up!" },
    "community": { feed: [
      { text: "CactusViewer joined the giveaway", atMs: Date.now() },
      { text: "A new poll started", atMs: Date.now() - 600000 }
    ] },
    "session-recap": { title: "Session Recap", stats: [
      { label: "Peak viewers", value: 42 }, { label: "New follows", value: 7 },
      { label: "New subs", value: 3 }, { label: "Chat messages", value: 812 }
    ] },
    "commercial-break": { secondsLeft: 30, message: "Back in a moment" },
    "hype-train": { active: true, level: 2, total: 1650, progress: 650, goal: 1000, expiresAtMs: null },
    "clip-replay": { previewFrame: true, message: "Highlight clipped by CactusViewer" },
    "subathon": { label: "Subathon", endsAtMs: Date.now() + 5400000, current: 18, goal: 50 },
    "goals": { goals: [
      { label: "Follower goal", current: 42, target: 100 }, { label: "Sub goal", current: 7, target: 20 }
    ] },
    "poll-prediction": { title: "Which game next?", status: "running", options: [
      { label: "Cactus Run", votes: 12 }, { label: "Dino Dash", votes: 7 }, { label: "Pixel Farm", votes: 3 }
    ] },
    "fusion-chat": { messages: [
      { platform: "twitch", user: "CactusViewer", text: "Hello chat!", colorHex: "#a855f7" },
      { platform: "youtube", user: "CactusFan", text: "Great stream" }
    ] },
    "audio-visualizer": { label: "Voice", level: 0.62 },
    "emote-gigantify": { text: "Hype!" }
  };
  var designPreview = window.location.hash === "#design-preview" &&
    Object.prototype.hasOwnProperty.call(designSamples, route);
  var rehearsalPreview = window.location.hash === "#rehearsal" || pathParts[1] === "preview";
  // Boot: die Inline-Listener der Seiten (onState) wurden VOR diesem
  // Listener registriert und laufen daher zuerst — Reihenfolge gesichert.
  // applyParams läuft hier bewusst NACH den Seiten-Listenern: sie lesen
  // api.params (schon beim Skriptstart berechnet), schreiben aber kein Theme.
  document.addEventListener("DOMContentLoaded", function () {
    // Diagnosetexte gehören nicht ins OBS-Bild: alle Overlays außer der Fernbedienung zeigen sie nur in der
    // App-Vorschau (siehe `[data-stream-output]` in cactus-overlay.css).
    if (route !== "remote" && document.body) {
      document.body.setAttribute("data-stream-output", "");
    }
    if (rehearsalPreview || window.location.hash === "#live-preview" || window.location.hash === "#design-preview") {
      document.documentElement.setAttribute("data-overlay-preview", "");
    }
    applyParams(parsed.values, parsed.issues);
    if (rehearsalPreview) {
      window.addEventListener("message", function (event) {
        if (event.origin !== "tauri://localhost" && event.origin !== "http://tauri.localhost" &&
            event.origin !== "http://localhost:1420" && event.origin !== window.location.origin) return;
        if (window.parent === window || event.source !== window.parent || !event.data ||
            event.data.type !== "cactus-rehearsal" || typeof api.onState !== "function") return;
        api.onState(event.data.payload);
      });
      return;
    }
    if (designPreview && typeof api.onState === "function") {
      api.onState(designSamples[route]);
      return;
    }
    start(DEFAULT_INTERVAL_MS);
  });
})();
