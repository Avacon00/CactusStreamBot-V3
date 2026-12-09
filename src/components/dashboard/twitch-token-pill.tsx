/**
 * Twitch-Token-Ablaufanzeige im Go-Live-Check (16.11.2026): zeigt die
 * Restlaufzeit des Tokens und warnt sichtbar, wenn sie knapp wird oder die
 * automatische Erneuerung scheitert — damit das vor dem Livegang auffällt.
 */

import * as React from "react";
import { Link } from "react-router";
import { twitchTokenLevel } from "@cactus/core";
import { useI18n } from "@/i18n";
import { cn } from "@/lib/utils";
import { useTwitchTokenStore } from "@/stores/useTwitchTokenStore";
import { statusText } from "@/lib/status-text";

/** Restlaufzeit kompakt: „3 h 12 min" bzw. „12 min". */
function formatTokenRemaining(remainingMs: number): {
  hours: number;
  minutes: number;
} {
  const totalMinutes = Math.max(0, Math.floor(remainingMs / 60_000));
  return { hours: Math.floor(totalMinutes / 60), minutes: totalMinutes % 60 };
}

export function TwitchTokenPill(): React.JSX.Element | null {
  const { t } = useI18n();
  const status = useTwitchTokenStore((s) => s.status);
  const expiresAtMs = useTwitchTokenStore((s) => s.expiresAtMs);
  const error = useTwitchTokenStore((s) => s.error);
  const hasRefreshToken = useTwitchTokenStore((s) => s.hasRefreshToken);
  const [nowMs, setNowMs] = React.useState(() => Date.now());

  React.useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 30_000);
    return () => clearInterval(id);
  }, []);

  if (status === "unknown" || status === "none") return null;

  const level = twitchTokenLevel(expiresAtMs, nowMs);
  const failed = status === "error";
  let label: string;
  if (level === "expired") {
    label = t("dashboard.tokenCheck.expired");
  } else if (expiresAtMs === null) {
    label = failed
      ? t("dashboard.tokenCheck.checkFailed")
      : t("dashboard.tokenCheck.noExpiry");
  } else {
    const { hours, minutes } = formatTokenRemaining(expiresAtMs - nowMs);
    label =
      hours > 0
        ? t("dashboard.tokenCheck.remainingHours", { hours, minutes })
        : t("dashboard.tokenCheck.remainingMinutes", { minutes });
  }
  const tone =
    level === "expired" || (failed && level !== "ok")
      ? "danger"
      : failed || level === "warn"
        ? "warn"
        : "ok";
  const title =
    failed && error
      ? t("dashboard.tokenCheck.errorTitle", { error: statusText(t, error) })
      : hasRefreshToken
        ? t("dashboard.tokenCheck.autoRefresh")
        : t("dashboard.tokenCheck.noRefresh");

  return (
    <Link
      to="/settings/accounts"
      title={title}
      data-testid="twitch-token-pill"
      data-tone={tone}
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-meta transition-colors hover:bg-secondary/60",
        tone === "ok" && "border-border bg-secondary/40 text-muted-foreground",
        tone === "warn" && "border-warning/50 bg-warning/10 text-warning-text",
        tone === "danger" &&
          "border-destructive/50 bg-destructive/10 text-destructive-text",
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          "size-2 rounded-full",
          tone === "ok" && "bg-success",
          tone === "warn" && "bg-warning",
          tone === "danger" && "bg-destructive",
        )}
      />
      <span>{label}</span>
      {failed ? <span className="sr-only">{title}</span> : null}
    </Link>
  );
}
