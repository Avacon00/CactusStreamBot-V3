/**
 * Moderationsauswertung (§12): Caps, Links, Black-/Whitelist und aktivierte Regeln
 * anhand des Fachkontexts.
 *
 * Das Ergebnis ist eine EMPFEHLUNG: Delete/Timeout/Ban brauchen passende Rechte und
 * eine kontrollierte Provideraktion. Die Anzeige einer lokalen Regel ist keine
 * Garantie, dass ein externer Eingriff erfolgreich ausgeführt wurde.
 */

import type {
  CapsRuleParams,
  EmotesRuleParams,
  LengthRuleParams,
  LinksRuleParams,
  ModerationContext,
  ModRule,
  ModViolation,
  RepeatRuleParams,
  SymbolsRuleParams,
  TermListRuleParams,
} from "@cactus/contracts";

/** Broadcaster/Moderatoren sind von AutoMod-Regeln ausgenommen (konfigurierbar über Regeln selbst). */
const EXEMPT_ROLES = ["broadcaster", "moderator"] as const;

const URL_PATTERN = /https?:\/\/[^\s]+/gi;
/** Satzzeichen, die an einer Adresse kleben, aber nicht dazugehören. */
const TRAILING_PUNCTUATION = /[)\]}>,.;:!?"'»“”]$/u;
/** Zusammenhängende Folge „label.label…", wie sie in Adressen ohne `http://` vorkommt. */
const DOTTED_NAME = /(?<![\p{L}\p{N}_-])(?:[\p{L}\p{N}-]+\.)+[\p{L}\p{N}-]+(?![\p{L}\p{N}_-])/gu;
/** Endungen, bei denen ein bloßes „name.endung" als Adresse zählt. */
const DOMAIN_ENDINGS = new Set(
  "com net org de at ch li info biz ru su tv io xyz uk fr nl pl eu cc ly fm cn jp br tk ml ga cf gq ws icu buzz".split(" "),
);
/**
 * Endungen, die auch Wörter sind, aber in Werbung häufig vorkommen. Bloß zählen sie nur klein oder GANZ GROSS
 * geschrieben: „Danke.Top" ist ein Satzende ohne Leerzeichen. Alle übrigen Endungen (etwa „es", „gg", „lol",
 * „game") sind im Chat meist Tippfehler und zählen nur mit `www.` oder Pfad.
 */
const WORD_ENDINGS = new Set("app click dev link live online page pro shop site store top website".split(" "));

export function evaluateMessage(rules: readonly ModRule[], ctx: ModerationContext): ModViolation[] {
  if (ctx.roles.some((r) => (EXEMPT_ROLES as readonly string[]).includes(r))) {
    return [];
  }
  const violations: ModViolation[] = [];
  for (const rule of rules) {
    if (!rule.enabled) continue;
    const hit = evaluateRule(rule, ctx);
    if (hit) violations.push(hit);
  }
  return violations;
}

function evaluateRule(rule: ModRule, ctx: ModerationContext): ModViolation | null {
  switch (rule.kind) {
    case "caps":
      return evaluateCaps(rule, rule.params as CapsRuleParams, ctx);
    case "links":
      return evaluateLinks(rule, rule.params as LinksRuleParams, ctx);
    case "blacklist":
      return evaluateTerms(rule, rule.params as TermListRuleParams, ctx, "blacklist");
    case "whitelist": {
      // Whitelist-Modus: Nachricht ist nur erlaubt, wenn sie einen allowlisted Begriff/Kontext
      // erfüllt — hier als Umkehrung modelliert: Treffer = Verstoß, wenn KEIN Term enthalten ist
      // und die Regel als "nur erlaubte Begriffe"-Gate konfiguriert ist.
      const params = rule.params as TermListRuleParams;
      if (params.terms.length === 0) return null;
      const lower = ctx.text.toLowerCase();
      const hasAllowed = params.terms.some((t) => containsTerm(lower, t.toLowerCase()));
      if (hasAllowed) return null;
      return violation(rule, "whitelist", "Kein erlaubter Begriff enthalten");
    }
    case "repeat":
      return evaluateRepeat(rule, rule.params as RepeatRuleParams, ctx);
    case "emotes":
      return evaluateEmotes(rule, rule.params as EmotesRuleParams, ctx);
    case "symbols":
      return evaluateSymbols(rule, rule.params as SymbolsRuleParams, ctx);
    case "length":
      return evaluateLength(rule, rule.params as LengthRuleParams, ctx);
  }
}

/** Vergleichsform für „gleiche Nachricht“: klein, Leerraum zusammengefasst. */
export function normalizeForRepeat(text: string): string {
  return text.toLowerCase().replace(/\s+/g, " ").trim();
}

function evaluateRepeat(rule: ModRule, params: RepeatRuleParams, ctx: ModerationContext): ModViolation | null {
  const current = normalizeForRepeat(ctx.text);
  if (current.length < 3) return null; // „ok“, „gg“ und Co. sind keine Wiederholung im Sinne der Regel
  const now = ctx.nowMs ?? Date.now();
  const cutoff = now - params.windowSeconds * 1000;
  const same = (ctx.recentOwnMessages ?? []).filter(
    (m) => m.atMs >= cutoff && normalizeForRepeat(m.text) === current,
  ).length;
  const total = same + 1; // die neue Nachricht zählt mit
  if (total >= params.maxRepeats) {
    return violation(rule, "repeat", `Dieselbe Nachricht ${total}× in ${params.windowSeconds} s`);
  }
  return null;
}

function evaluateEmotes(rule: ModRule, params: EmotesRuleParams, ctx: ModerationContext): ModViolation | null {
  const count = ctx.emoteCount ?? 0;
  if (count > params.maxEmotes) {
    return violation(rule, "emotes", `${count} Emotes (Limit ${params.maxEmotes})`);
  }
  return null;
}

/** Was der Zuschauer selbst geschrieben hat. */
const typed = (ctx: ModerationContext): string => ctx.typedText ?? ctx.text;

function evaluateSymbols(rule: ModRule, params: SymbolsRuleParams, ctx: ModerationContext): ModViolation | null {
  const text = typed(ctx).replace(/\s/g, "");
  if (typed(ctx).length < params.minTextLength || text.length === 0) return null;
  // Buchstaben, Ziffern und Emoji gelten nicht als Sonderzeichen; alles Übrige schon (inkl. Zalgo-Kombizeichen).
  const symbols = [...text].filter((ch) => !/[\p{L}\p{N}\p{Extended_Pictographic}]/u.test(ch)).length;
  const percent = (symbols / [...text].length) * 100;
  if (percent > params.maxSymbolPercent) {
    return violation(rule, "symbols", `Sonderzeichen-Anteil ${Math.round(percent)}% über Limit ${params.maxSymbolPercent}%`);
  }
  return null;
}

function evaluateLength(rule: ModRule, params: LengthRuleParams, ctx: ModerationContext): ModViolation | null {
  if (typed(ctx).length > params.maxLength) {
    return violation(rule, "length", `${typed(ctx).length} Zeichen (Limit ${params.maxLength})`);
  }
  return null;
}

function evaluateCaps(rule: ModRule, params: CapsRuleParams, ctx: ModerationContext): ModViolation | null {
  const text = typed(ctx);
  if (text.length < params.minTextLength) return null;
  const letters = text.replace(/[^A-Za-zÄÖÜäöüß]/g, "");
  if (letters.length === 0) return null;
  const upper = letters.replace(/[^A-ZÄÖÜ]/g, "");
  const percent = (upper.length / letters.length) * 100;
  if (percent > params.maxCapsPercent) {
    return violation(rule, "caps", `Caps-Anteil ${Math.round(percent)}% über Limit ${params.maxCapsPercent}%`);
  }
  let consecutive = 0;
  let max = 0;
  for (const ch of text) {
    if (ch >= "A" && ch <= "Z") {
      consecutive += 1;
      max = Math.max(max, consecutive);
    } else {
      consecutive = 0;
    }
  }
  if (max > params.maxConsecutiveCaps) {
    return violation(rule, "caps", `${max} aufeinanderfolgende Großbuchstaben (Limit ${params.maxConsecutiveCaps})`);
  }
  return null;
}

function evaluateLinks(rule: ModRule, params: LinksRuleParams, ctx: ModerationContext): ModViolation | null {
  if (ctx.linkPermitted === true) return null; // `!permit`: ein Moderator hat Links freigegeben
  for (const host of linkedHosts(typed(ctx))) {
    if (params.allowList.some((d) => hostMatches(host, d))) continue; // Whitelist schlägt Blacklist
    if (params.blockAllLinks || params.blockList.some((d) => hostMatches(host, d))) {
      return violation(rule, "links", `Link zu ${host} ist nicht erlaubt`);
    }
  }
  return null;
}

/** Alle Ziele eines Textes, mit und ohne Schema, als normalisierte Hostnamen (Audit M2). */
function linkedHosts(text: string): string[] {
  const hosts: string[] = [];
  const add = (url: string): void => {
    const host = extractHost(url);
    if (host) hosts.push(host);
  };
  const rest = text.replace(URL_PATTERN, (url) => {
    let end = url.length;
    while (end > 0 && TRAILING_PUNCTUATION.test(url[end - 1]!)) end--;
    add(url.slice(0, end));
    return " ";
  });
  for (const match of rest.matchAll(DOTTED_NAME)) {
    const name = addressIn(match[0], rest[match.index + match[0].length] === "/");
    if (name !== null) add(`http://${name}`);
  }
  return hosts;
}

/**
 * Der Teil einer Punktfolge, der eine Adresse ist; `null` = gewöhnlicher Text. Mit `www.` oder Pfad reicht jede
 * Endung aus Buchstaben, sonst muss eine bekannte Endung vorkommen (die letzte zählt, damit
 * „youtube.com.beispiel.net" nicht als YouTube durchgeht).
 */
function addressIn(dotted: string, hasPath: boolean): string | null {
  const labels = dotted.split(".");
  const last = labels.at(-1) ?? "";
  if ((hasPath || labels[0]?.toLowerCase() === "www") && /^\p{L}{2,}$/u.test(last)) return dotted;
  for (let end = labels.length - 1; end > 0; end -= 1) {
    const ending = labels[end] ?? "";
    const lower = ending.toLowerCase();
    const known =
      DOMAIN_ENDINGS.has(lower) ||
      (WORD_ENDINGS.has(lower) && (ending === lower || ending === ending.toUpperCase()));
    if (known && /\p{L}/u.test(labels[end - 1] ?? "")) return labels.slice(0, end + 1).join(".");
  }
  return null;
}

function evaluateTerms(
  rule: ModRule,
  params: TermListRuleParams,
  ctx: ModerationContext,
  kind: "blacklist",
): ModViolation | null {
  const lower = ctx.text.toLowerCase();
  for (const term of params.terms) {
    if (term.trim().length === 0) continue;
    if (containsTerm(lower, term.toLowerCase())) {
      return violation(rule, kind, `Blockierter Begriff erkannt`);
    }
  }
  return null;
}

/** Wortgrenzen-Matching, case-insensitive (§12). */
export function containsTerm(haystackLower: string, termLower: string): boolean {
  const escaped = termLower.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // The term is escaped as literal text above. Only the fixed Unicode boundaries are regex syntax.
  // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp
  const pattern = new RegExp(`(^|[^\\p{L}\\p{N}])${escaped}([^\\p{L}\\p{N}]|$)`, "u");
  return pattern.test(haystackLower);
}

function extractHost(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase().replace(/\.+$/, "") || null;
  } catch {
    return null;
  }
}

/** Listeneintrag wie eine Adresse lesen: Schema, `www.`, Pfad, Groß- und Umlautschreibung spielen keine Rolle. */
function hostMatches(host: string, entry: string): boolean {
  const raw = entry.trim();
  if (raw === "") return false;
  const domain = extractHost(raw.includes("://") ? raw : `http://${raw}`)?.replace(/^www\./, "");
  return domain !== undefined && (host === domain || host.endsWith(`.${domain}`));
}

function violation(rule: ModRule, kind: ModViolation["kind"], reason: string): ModViolation {
  return { ruleId: rule.id, kind, reason, action: rule.action, timeoutSeconds: rule.timeoutSeconds };
}
