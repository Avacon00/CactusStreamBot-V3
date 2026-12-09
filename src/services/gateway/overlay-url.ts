/**
 * Overlay-URL-Bau (§15, BigPrompt §3.1): die App erzeugt die OBS-URL, das
 * Overlay prüft sie beim Laden ein zweites Mal.
 *
 * Regeln:
 * - Nur Parameter, die der Routen-Spec erlaubt UND gültig sind, landen in der
 *   URL. Alles andere wird verworfen — aber SICHTBAR: `issues` nennt Schlüssel,
 *   Rohwert, Grund und Ersatzwert, die UI zeigt das an (§06, nie still kippen).
 * - Defaults werden NICHT angehängt. Eine URL ohne Optionen ist byte-identisch
 *   zur bisherigen Pairing-URL; laufende OBS-Quellen verändern sich nicht
 *   (BigPrompt §3.1, Akzeptanz 5) und `isStalePairing` bleibt aussagekräftig.
 * - Das Token ist Pairing-Material und wird ausschließlich aus dem Pairing
 *   übernommen. Ein `token` in den Optionen ist ein unbekannter Parameter und
 *   wird verworfen — es kann den echten Token weder ersetzen noch ergänzen.
 * - Keine App-Secrets: außer dem Pairing-Token steht nichts Sensibles hier.
 */

import {
  OVERLAY_ROUTE_PARAMS,
  REMOTE_ROUTE,
  validateOverlayParams,
  type OverlayParamIssue,
  type OverlayRoute,
} from "@cactus/contracts";

export type OverlayUrlOptions = Readonly<Record<string, string | number | undefined>>;

export interface OverlayUrlResult {
  url: string;
  /** Angehängte Parameter in Spec-Reihenfolge (deterministische URLs). */
  applied: Record<string, string>;
  issues: OverlayParamIssue[];
}

/**
 * Ein ausdrücklich gewählter Akzent bleibt in der URL, auch wenn er dem Standardwert (mint) entspricht:
 * ohne `accent` gilt die Eigenfarbe des Themes, mit `accent=mint` Mint.
 */
function isChosenAccent(key: string, options: OverlayUrlOptions): boolean {
  return key === "accent" && options[key] !== undefined;
}

/** Pfad einer Route — `/remote` ist eine eigene Seite, kein Overlay (§15). */
export function overlayPath(route: OverlayRoute | typeof REMOTE_ROUTE): string {
  return route === REMOTE_ROUTE ? "/remote" : `/overlay/${route}`;
}

/**
 * Die Musikquelle MUSS über `localhost` laden: YouTube lehnt auf Seiten, die über die IP-Adresse
 * `127.0.0.1` geöffnet werden, manche Videos ab (Fehler 150, reproduziert am 25.11.2026).
 * Alle anderen Routen bleiben unverändert, damit eingetragene OBS-URLs gültig bleiben.
 */
export function withSourceHost(route: string, url: string): string {
  return route === "music" ? url.replace("//127.0.0.1:", "//localhost:") : url;
}

/**
 * Querystring der gültigen, vom Default abweichenden Optionen.
 * Reihenfolge = Schlüsselreihenfolge des Routen-Specs, nicht die Eingabe.
 */
export function buildOverlayQuery(route: OverlayRoute, options: OverlayUrlOptions = {}): OverlayUrlResult["applied"] {
  const { accepted } = validateOverlayParams(route, options);
  const applied: Record<string, string> = {};
  for (const [key, spec] of Object.entries(OVERLAY_ROUTE_PARAMS[route] ?? {})) {
    const value = accepted[key];
    if (value !== undefined && (value !== spec.default || isChosenAccent(key, options))) applied[key] = value;
  }
  return applied;
}

/**
 * Baut die vollständige Browserquellen-URL.
 *
 * `baseUrl` kommt aus `GatewayInfo.baseUrl` (tatsächlich gebundener Port,
 * niemals eine Konstante annehmen, §15). Ohne Basis-URL oder ohne Token wird
 * geworfen statt eine halbe URL zu liefern, die in OBS nur eine Fehlerseite
 * ergibt.
 */
export function buildOverlayUrl(
  baseUrl: string,
  route: OverlayRoute | typeof REMOTE_ROUTE,
  token: string,
  options: OverlayUrlOptions = {},
): OverlayUrlResult {
  if (!baseUrl) throw new Error("gateway base URL is missing — start the gateway first");
  if (!token) throw new Error(`no pairing token for "${route}" — pair it on the Overlays page first`);

  // Remote hat keinen Zustands-Renderer und keinen Param-Spec: Optionen sind
  // dort unbekannt und werden gemeldet, nicht heimlich angehängt.
  const paramRoute = route === REMOTE_ROUTE ? null : route;
  const { accepted, issues } = paramRoute === null
    ? { accepted: {} as Record<string, string>, issues: unknownOptions(options) }
    : validateOverlayParams(paramRoute, options);

  const applied: Record<string, string> = {};
  if (paramRoute !== null) {
    for (const [key, spec] of Object.entries(OVERLAY_ROUTE_PARAMS[paramRoute] ?? {})) {
      const value = accepted[key];
      if (value !== undefined && (value !== spec.default || isChosenAccent(key, options))) applied[key] = value;
    }
  }

  const url = new URL(`${baseUrl.replace(/\/+$/, "")}${overlayPath(route)}`);
  url.searchParams.set("token", token);
  for (const [key, value] of Object.entries(applied)) {
    url.searchParams.set(key, value);
  }
  return { url: withSourceHost(route, url.toString()), applied, issues };
}

/** Alle Optionen sind auf einer Route ohne Spec unbekannt. */
function unknownOptions(options: OverlayUrlOptions): OverlayParamIssue[] {
  return Object.keys(options)
    .filter((key) => options[key] !== undefined)
    .map((key) => ({ key, value: String(options[key]), reason: "unknown-param" as const, fallback: "" }));
}

/**
 * Liest die Optionen aus einer bestehenden Overlay-URL zurück (z. B. um eine
 * gespeicherte Pairing-URL in der UI wiederzugeben). Der Token wird NIE
 * zurückgegeben — er gehört nicht in Anzeigezustände außerhalb des Pairings.
 */
export function readOverlayOptions(url: string): Record<string, string> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return {};
  }
  const out: Record<string, string> = {};
  parsed.searchParams.forEach((value, key) => {
    if (key !== "token") out[key] = value;
  });
  return out;
}