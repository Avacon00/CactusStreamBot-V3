/**
 * Antwortvorlagen (§12): Vorlagen ersetzen nur bekannte Variablen und begrenzen
 * Ausgabegröße und Missbrauchspotenzial. Importierte Texte werden nicht als Code
 * ausgeführt — es gibt ausschließlich Ersetzung, keine Auswertung.
 */

/**
 * Kanonische Variablenmenge. Unbekannte Platzhalter bleiben literal stehen.
 * {game}/{title}/{viewers} werden zur Laufzeit von der Befehls-Laufzeit
 * (src/hooks/use-commands.ts) aus der echten Helix-streams-Antwort gefüllt.
 */
export const TEMPLATE_VARS = [
  "user",
  "channel",
  "count",
  "text",
  "reward",
  "amount",
  "points",
  "uptime",
  "viewers",
  "title",
  "game",
  "command",
  "touser",
  "random",
  "followage",
] as const;

export type TemplateVar = (typeof TEMPLATE_VARS)[number];

export interface RenderTemplateOptions {
  /** Harte Obergrenze der Ausgabe (Default 500). Abschneiden wird mit suffix markiert. */
  maxOutputChars?: number;
  /** Anhängsel bei Trunkierung (Default "…"). */
  truncateSuffix?: string;
}

const PLACEHOLDER = /\{([a-zA-Z][a-zA-Z0-9_]*)\}/g;

/**
 * Ersetzt `{name}` für bekannte Variablen (TEMPLATE_VARS) mit den übergebenen Werten.
 *
 * Sicherheitsregeln:
 * - Unbekannte Platzhalter bleiben literal erhalten (kein stiller Datenverlust, keine
 *   Überraschung im Chat-Output).
 * - Single-Pass-Ersetzung: Ersetzte Werte werden NICHT erneut gescannt — injizierte
 *   Platzhalter in Nutzertext ({text}) können keine Rekursion auslösen.
 * - Ausgabe wird auf maxOutputChars begrenzt.
 * - Ein Wert, der KEIN renderbarer Fakt ist (undefined, null, NaN/Infinity), ersetzt
 *   nie — der Platzhalter bleibt literal stehen. Sonst stünde wortwörtlich
 *   "undefined" im Chat, wenn ein Aufrufer eine optionale Zahl durchreicht
 *   (z. B. {viewers}, während keine Stream-Info lesbar ist). Leere Zeichenketten
 *   sind dagegen ein echtes Ergebnis ("kein Titel gesetzt") und werden eingefügt;
 *   ob ein Providerfeld leer als „kein Wert" gilt, entscheidet der Aufrufer —
 *   use-commands übergibt leere Stream-Felder gar nicht, dort bleibt der
 *   Platzhalter sichtbar stehen.
 */
export function renderTemplate(
  template: string,
  vars: Partial<Record<TemplateVar, string | number | null>>,
  options: RenderTemplateOptions = {},
): string {
  const maxOutputChars = options.maxOutputChars ?? 500;
  const suffix = options.truncateSuffix ?? "…";

  const rendered = template.replace(PLACEHOLDER, (match, name: string) => {
    if (!isTemplateVar(name)) return match; // unbekannt → literal
    const value = vars[name];
    if (!isRenderable(value)) return match; // bekannt, aber kein Wert → literal
    return String(value);
  });

  return truncateOutput(rendered, maxOutputChars, suffix);
}

/**
 * Nur echte Fakten dürfen ersetzen: undefined/null (kein Wert geholt) und
 * nicht-endliche Zahlen (z. B. NaN aus einer defekten Provider-Antwort) lassen
 * den Platzhalter stehen — "undefined"/"NaN" gehören nicht in einen Chat.
 */
function isRenderable(value: string | number | null | undefined): value is string | number {
  if (value === undefined || value === null) return false;
  return typeof value === "string" || Number.isFinite(value);
}

export function isTemplateVar(name: string): name is TemplateVar {
  return (TEMPLATE_VARS as readonly string[]).includes(name);
}

function truncateOutput(text: string, maxChars: number, suffix: string): string {
  if (text.length <= maxChars) return text;
  const keep = Math.max(0, maxChars - suffix.length);
  return text.slice(0, keep) + suffix;
}
