/**
 * UI-Helfer.
 *
 * cn(): Eigene Minimal-Implementierung OHNE clsx/tailwind-merge (keine neuen
 * Dependencies ohne begründete Entscheidung, §01). Klassen-Konfliktstrategie:
 * Für die häufigsten Tailwind-Gruppen gewinnt die LETZTE Klasse (last-wins),
 * was dem tailwind-merge-Verhalten für unsere Komponenten-Overrides entspricht.
 * Grenze dokumentiert: komplexe Varianten-Konflikte (responsive/media Prefixe)
 * werden NICHT erkannt — bei Bedarf twMerge-Dependency begründet hinzufügen.
 */

export type ClassValue = string | number | null | undefined | false | Record<string, unknown> | ClassValue[];

const CONFLICT_PREFIXES = [
  "bg-",
  "text-",
  "border-",
  "rounded-",
  "p-",
  "px-",
  "py-",
  "pt-",
  "pb-",
  "pl-",
  "pr-",
  "m-",
  "mx-",
  "my-",
  "mt-",
  "mb-",
  "ml-",
  "mr-",
  "gap-",
  "w-",
  "h-",
  "min-w-",
  "min-h-",
  "max-w-",
  "max-h-",
  "grid-",
  "items-",
  "justify-",
  "font-",
  "opacity-",
  "shadow-",
] as const;

/** Flex-Gruppen getrennt halten, damit `flex-1` kein `flex-col` überschreibt. */
const FLEX_DIRECTION_CLASSES = new Set(["flex-row", "flex-row-reverse", "flex-col", "flex-col-reverse"]);
const FLEX_WRAP_CLASSES = new Set(["flex-wrap", "flex-wrap-reverse", "flex-nowrap"]);
const FLEX_SIZE_CLASSES = new Set(["flex-1", "flex-auto", "flex-initial", "flex-none"]);
const FLEX_GROW_CLASSES = new Set(["flex-grow", "flex-grow-0", "grow", "grow-0"]);
const FLEX_SHRINK_CLASSES = new Set(["flex-shrink", "flex-shrink-0", "shrink", "shrink-0"]);
const FONT_FAMILY_CLASSES = new Set(["font-sans", "font-serif", "font-mono"]);
const BORDER_STYLE_CLASSES = new Set([
  "border-solid",
  "border-dashed",
  "border-dotted",
  "border-double",
  "border-hidden",
  "border-none",
]);

/** Ausrichtung: eigene Konfliktgruppe — gehört NICHT zur `text-`Farbgruppe. */
const TEXT_ALIGN_CLASSES = new Set([
  "text-left",
  "text-center",
  "text-right",
  "text-justify",
  "text-start",
  "text-end",
]);

/** Schriftgrößen: ebenfalls eigene Gruppe (sonst fräße `text-sm` oder `text-label` die Farbe). */
const TEXT_SIZE_CLASSES = new Set([
  "text-xs",
  "text-sm",
  "text-base",
  "text-lg",
  "text-xl",
  "text-2xl",
  "text-3xl",
  "text-4xl",
  "text-5xl",
  "text-6xl",
  "text-7xl",
  "text-8xl",
  "text-9xl",
  "text-page-title",
  "text-card-title",
  "text-body",
  "text-label",
  "text-caption",
  "text-meta",
  "text-tech",
]);

function prefixOf(cls: string): string | null {
  // `text-` deckt DREI unabhängige Tailwind-Gruppen ab (Farbe, Schriftgröße,
  // Ausrichtung). Nur nach Präfix zu gruppieren ließ cn("text-red-500",
  // "text-center") die Farbe kommentarlos verlieren (Befund 11.11.) — die
  // Gruppen werden deshalb vor der Präfix-Prüfung getrennt.
  if (TEXT_ALIGN_CLASSES.has(cls)) return "text-align";
  if (TEXT_SIZE_CLASSES.has(cls)) return "text-size";
  // Beliebige Schriftgrößen (text-[13px], text-[length:0.9rem]) sind Größe, nie Farbe.
  if (/^text-\[(length:)?[\d.]+(px|rem|em)\]$/.test(cls)) return "text-size";
  if (FLEX_DIRECTION_CLASSES.has(cls)) return "flex-direction";
  if (FLEX_WRAP_CLASSES.has(cls)) return "flex-wrap";
  if (FLEX_SIZE_CLASSES.has(cls)) return "flex-size";
  if (FLEX_GROW_CLASSES.has(cls)) return "flex-grow";
  if (FLEX_SHRINK_CLASSES.has(cls)) return "flex-shrink";
  if (FONT_FAMILY_CLASSES.has(cls)) return "font-family";
  if (BORDER_STYLE_CLASSES.has(cls)) return "border-style";
  if (/^border-[0248]$/.test(cls)) return "border-width";
  if (/^border-[trblxyse](-[0248])?$/.test(cls)) return cls.slice(0, 8);
  // `gap-x-*` und `gap-y-*` sind getrennte Achsen: cn("gap-x-6", "gap-y-4") darf keine verwerfen.
  const axisGap = /^(gap|space)-([xy])-/.exec(cls);
  if (axisGap) return `${axisGap[1]}-${axisGap[2]}`;
  for (const p of CONFLICT_PREFIXES) {
    if (cls.startsWith(p)) return p;
  }
  return null;
}

export function cn(...inputs: ClassValue[]): string {
  const classes: string[] = [];
  const seenPrefix = new Map<string, number>(); // prefix → index in classes

  const push = (cls: string): void => {
    if (!cls.trim()) return;
    const prefix = prefixOf(cls);
    if (prefix !== null) {
      const prev = seenPrefix.get(prefix);
      if (prev !== undefined) {
        classes[prev] = cls; // last-wins
        return;
      }
      seenPrefix.set(prefix, classes.length);
    }
    classes.push(cls);
  };

  const walk = (value: ClassValue): void => {
    if (value === null || value === undefined || value === false) return;
    if (typeof value === "string") {
      for (const part of value.split(/\s+/)) push(part);
      return;
    }
    if (typeof value === "number") {
      push(String(value));
      return;
    }
    if (Array.isArray(value)) {
      for (const v of value) walk(v);
      return;
    }
    if (typeof value === "object") {
      for (const [key, active] of Object.entries(value)) {
        if (active) {
          for (const part of key.split(/\s+/)) push(part);
        }
      }
    }
  };

  for (const input of inputs) walk(input);
  return classes.filter(Boolean).join(" ");
}

/** Clipboard mit Fallback für WebViews ohne Clipboard API. */
export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Manche WebViews stellen die API bereit, verweigern den Zugriff aber.
  }
  if (typeof document.execCommand !== "function") return false;
  const previousFocus = document.activeElement;
  const field = document.createElement("textarea");
  field.value = text;
  field.readOnly = true;
  field.style.cssText = "position:fixed;top:0;left:0;opacity:0;pointer-events:none";
  document.body.append(field);
  try {
    field.select();
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    field.remove();
    if (previousFocus instanceof HTMLElement) previousFocus.focus({ preventScroll: true });
  }
}
