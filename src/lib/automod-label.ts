import { AUTOMOD_CATEGORIES } from "@cactus/contracts";

type Translate = (key: string, vars?: Record<string, string | number>) => string;

/** Warum AutoMod eine Nachricht zurückhält, in der Sprache der App; Unbekanntes bleibt, wie Twitch es nennt. */
export function automodReasonLabel(t: Translate, reason: string, level?: number): string {
  if (reason === "blocked_term" || reason === "blocked_link") return t(`moderation.live.automodReason.${reason}`);
  const known = (AUTOMOD_CATEGORIES as readonly string[]).includes(reason);
  const label = known ? t(`moderation.automodSettings.categories.${reason}`) : reason === "automod" ? "AutoMod" : reason;
  return level !== undefined && level > 0 ? `${label} · ${t("moderation.live.automodReason.level", { level })}` : label;
}
