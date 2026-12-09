/**
 * ConnectionIndicator (§07): verständliche Verbindungszustände.
 * Nicht konfiguriert / Prüfung läuft / verbunden / eingeschränkt fallen NICHT
 * in einem grünen Online-Punkt zusammen — je Zustand eigenes Icon + eigener Text.
 * Status wird nie ausschließlich durch Farbe ausgedrückt (§08).
 */

import { AlertTriangle, CheckCircle2, CircleDashed, CloudOff, Loader2, RefreshCw, XCircle } from "lucide-react";
import type { ConnectionState } from "@cactus/contracts";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useI18n } from "@/i18n";
import { cn } from "@/lib/utils";

const stateIcon: Record<ConnectionState, React.ComponentType<{ className?: string }>> = {
  "not-configured": CircleDashed,
  checking: Loader2,
  connected: CheckCircle2,
  degraded: AlertTriangle,
  reconnecting: RefreshCw,
  error: XCircle,
  disconnected: CloudOff,
};

/**
 * Zustandsfarben (Befund 11.11.): *-text-Varianten statt der Basis-Tokens.
 * Für die Icons gilt WCAG 1.4.11 (3.0:1) — den Wert verfehlte nur
 * `text-destructive/80` im Dark-Mode mit 2.71:1. Die Text-Varianten tragen
 * dieselbe Farbfamilie und liegen in BEIDEN Themes über 3.0:1 (meist über
 * 4.5:1), sodass die Klasse auch dann hält, wenn sie jemand auf Text zieht.
 * `chart-2` bleibt Basis: reines Lade-/Spinner-Icon ohne *-text-Variante,
 * 4.08:1 (light) bzw. 5.51:1 (dark).
 */
const stateColor: Record<ConnectionState, string> = {
  "not-configured": "text-muted-foreground/70",
  checking: "text-chart-2",
  connected: "text-success-text",
  degraded: "text-warning-text",
  reconnecting: "text-chart-2",
  error: "text-destructive-text",
  disconnected: "text-destructive-text/80",
};

export interface ConnectionIndicatorProps {
  label: string;
  state: ConnectionState;
  /** Zusatzdetail für Tooltip, z. B. Fehlerursache. */
  detail?: string;
  /** Streamer-Modus: Details ausblenden (§07). */
  streamerMode?: boolean;
  /** Neutrale Info-Farbe für optionale Komponenten ohne SDK (z. B. Stream Deck). */
  tone?: "default" | "neutral";
}

export function ConnectionIndicator({
  label,
  state,
  detail,
  streamerMode,
  tone = "default",
}: ConnectionIndicatorProps): React.JSX.Element {
  const { t } = useI18n();
  const Icon = tone === "neutral" && state === "disconnected" ? CircleDashed : stateIcon[state];
  const stateText = t(`states.${state}`);
  const colorClass = tone === "neutral" ? "text-muted-foreground" : stateColor[state];

  /**
   * Kein role="status" (Befund 11.11.): das Dashboard rendert 6+ dieser
   * Indikatoren nebeneinander — jeder wäre eine eigene Live-Region und
   * Screenreader würden bei Zustandsänderungen dauernd unterbrechen.
   * Die zugängliche Textalternative bleibt erhalten: Label und Zustandstext
   * stehen im DOM (das Icon ist aria-hidden), der Tooltip wiederholt beides.
   * Eine Live-Region-Semantik ist bewusst nicht gesetzt — Verbindungswechsel
   * sind keine Eilmeldungen, und ein echtes „alert"-Bedürfnis deckt der
   * Fehlerbanner in App.tsx ab.
   */
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          className="flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Icon
            aria-hidden="true"
            className={cn(
              "size-4 shrink-0",
              colorClass,
              (state === "checking" || state === "reconnecting") && "animate-spin",
            )}
          />
          <span className="min-w-0 flex-1 truncate text-caption">
            {label}: <span className="font-medium">{stateText}</span>
          </span>
        </button>
      </TooltipTrigger>
      <TooltipContent side="right">
        <p>
          {label}: {stateText}
        </p>
        {detail && !streamerMode ? <p className="text-muted-foreground break-ids">{detail}</p> : null}
        {streamerMode ? <p className="text-muted-foreground">{t("streamerMode.detailsHidden")}</p> : null}
      </TooltipContent>
    </Tooltip>
  );
}
