import * as React from "react";
import { DeckInstructions } from "@/components/settings/deck-instructions";
import { AlertTriangle, Check, Loader2, MessageSquare, Minus, Smartphone, Zap } from "lucide-react";
import type { ConnectionState } from "@cactus/contracts";
import { Link } from "react-router";
import { useUiStore } from "@/stores/useUiStore";
import { useDeck } from "@/hooks/use-deck";
import { useI18n } from "@/i18n";
import { Button } from "@/components/ui/button";
import { deckService } from "@/services/devices/deck";
import { toast } from "@/components/ui/toast";
import { cn } from "@/lib/utils";

const DECK_SETTINGS = "/settings/localControl";

type ConnectionBrand = "twitch" | "obs" | "deck" | "youtube" | "remote";
// Brand silhouettes from the approved Main reference, shared by both connection views.
const BRAND_PATHS: Record<Exclude<ConnectionBrand, "remote">, string> = {
  "twitch": "M11.571 4.714h1.715v5.143H11.57zm4.715 0H18v5.143h-1.714zM6 0L1.714 4.286v15.428h5.143V24l4.286-4.286h3.428L22.286 12V0zm14.571 11.143l-3.428 3.428h-3.429l-3 3v-3H6.857V1.714h13.714Z",
  "youtube": "M23.498 6.186a3.016 3.016 0 0 0-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 0 0 .502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 0 0 2.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 0 0 2.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814zM9.545 15.568V8.432L15.818 12l-6.273 3.568z",
  "obs": "M12,24C5.383,24,0,18.617,0,12S5.383,0,12,0s12,5.383,12,12S18.617,24,12,24z M12,1.109 C5.995,1.109,1.11,5.995,1.11,12C1.11,18.005,5.995,22.89,12,22.89S22.89,18.005,22.89,12C22.89,5.995,18.005,1.109,12,1.109z M6.182,5.99c0.352-1.698,1.503-3.229,3.05-3.996c-0.269,0.273-0.595,0.483-0.844,0.78c-1.02,1.1-1.48,2.692-1.199,4.156 c0.355,2.235,2.455,4.06,4.732,4.028c1.765,0.079,3.485-0.937,4.348-2.468c1.848,0.063,3.645,1.017,4.7,2.548 c0.54,0.799,0.962,1.736,0.991,2.711c-0.342-1.295-1.202-2.446-2.375-3.095c-1.135-0.639-2.529-0.802-3.772-0.425 c-1.56,0.448-2.849,1.723-3.293,3.293c-0.377,1.25-0.216,2.628,0.377,3.772c-0.825,1.429-2.315,2.449-3.932,2.756 c-1.244,0.261-2.551,0.059-3.709-0.464c1.036,0.302,2.161,0.355,3.191-0.011c1.381-0.457,2.522-1.567,3.024-2.935 c0.556-1.49,0.345-3.261-0.591-4.54c-0.7-1.007-1.803-1.717-3.002-1.969c-0.38-0.068-0.764-0.098-1.148-0.134 c-0.611-1.231-0.834-2.66-0.528-3.996L6.182,5.99z",
  "deck": "M4 3.5h16A2.5 2.5 0 0 1 22.5 6v12A2.5 2.5 0 0 1 20 20.5H4A2.5 2.5 0 0 1 1.5 18V6A2.5 2.5 0 0 1 4 3.5zm.4 2A.9.9 0 0 0 3.5 6v12c0 .5.4.9.9.9h15.2c.5 0 .9-.4.9-.9V6c0-.5-.4-.9-.9-.9H4.4zm2.1 2.2h3.4v3.4H6.5V7.7zm5.8 0h3.4v3.4h-3.4V7.7zm-5.8 5.2h3.4v3.4H6.5v-3.4zm5.8 0h3.4v3.4h-3.4v-3.4zm5.5-5.2h1.5v8.6h-1.5V7.7z"
};
export const CONNECTION_TINT: Record<ConnectionBrand, string> = {
  twitch: "tint-lila",
  obs: "tint-blau",
  deck: "tint-grau",
  youtube: "tint-rosa",
  remote: "tint-gelb",
};

export function ConnectionBrandIcon({ provider, className }: {
  provider: ConnectionBrand;
  className?: string;
}): React.JSX.Element {
  if (provider === "remote") return <Smartphone aria-hidden="true" className={cn("text-foreground", className)} />;
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="currentColor"
      className={cn(
        provider === "twitch" ? "text-[var(--brand-twitch)]"
          : provider === "youtube" ? "text-[var(--brand-youtube)]" : "text-foreground",
        className,
      )}
    >
      <path d={BRAND_PATHS[provider]} />
    </svg>
  );
}

/** An absent or failed live query never implies unpaired or connected. */
export function deckConnectionPresentation(
  deck: Pick<ReturnType<typeof useDeck>, "status" | "error">,
): { state: ConnectionState; detailKey: string } {
  if (deck.error) return { state: "error", detailKey: "deck.unavailable" };
  if (!deck.status) return { state: "checking", detailKey: "deck.checking" };
  if (!deck.status.paired) return { state: "degraded", detailKey: "deck.unpaired" };
  return deck.status.connected
    ? { state: "connected", detailKey: "deck.connected" }
    : { state: "disconnected", detailKey: "deck.offline" };
}

/**
 * Handy-Fernsteuerung: aus = „nicht eingerichtet“ (grau), läuft ohne Gerät = wartet (blau), mit Gerät = verbunden.
 * Eine fehlende Antwort heißt nie „an“.
 */
export function remoteConnectionPresentation(
  remote: { status: { running: boolean; sessions: number } | null; error: string | null },
): { state: ConnectionState; detailKey: string; count: number } {
  const status = remote.error ? null : remote.status;
  if (!status || !status.running) return { state: "not-configured", detailKey: "nav.remote.off", count: 0 };
  if (status.sessions === 0) return { state: "checking", detailKey: "nav.remote.waiting", count: 0 };
  return { state: "connected", detailKey: "nav.remote.connected", count: status.sessions };
}

/** Common symbol, state pill and action layout for the dashboard providers. */
export function ConnectionRow({ id, label, provider, state, detail, corner, action }: {
  id: string;
  label: string;
  provider: ConnectionBrand;
  state: ConnectionState;
  detail?: string;
  corner?: "chat" | "events";
  action?: React.ReactNode;
}): React.JSX.Element {
  const { t } = useI18n();
  const checking = state === "checking" || state === "reconnecting";
  const StateIcon = state === "connected" ? Check : checking ? Loader2
    : state === "degraded" || state === "error" ? AlertTriangle : Minus;
  const CornerIcon = corner === "chat" ? MessageSquare : Zap;
  return (
    <div className="flex flex-wrap items-center gap-2 py-2" data-testid={`conn-${id}`}>
      <span className={cn(
        CONNECTION_TINT[provider],
        "relative inline-flex size-8 shrink-0 items-center justify-center rounded-lg bg-[var(--tint-f)]",
      )}>
        <ConnectionBrandIcon provider={provider} className="size-4" />
        {corner ? (
          <span className="absolute -bottom-1 -right-1 inline-flex size-4 items-center justify-center rounded-full bg-card text-[var(--tint-i)] shadow-sm">
            <CornerIcon aria-hidden="true" className="size-2.5" />
          </span>
        ) : null}
      </span>
      <div className="min-w-0 flex-1 basis-20">
        <p className="text-[length:13.5px] font-semibold leading-tight">{label}</p>
        {detail ? <p className="break-ids text-xs text-muted-foreground">{detail}</p> : null}
      </div>
      <span role="status" className={cn(
        "inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-semibold bg-[var(--tint-f)] text-[var(--tint-i)]",
        state === "connected" ? "tint-mint"
          : state === "error" || state === "disconnected" ? "tint-rosa"
            : state === "not-configured" ? "tint-grau" : "tint-gelb",
      )}>
        <StateIcon aria-hidden="true" className={cn("size-3", checking && "animate-spin motion-reduce:animate-none")} />
        {t(`states.${state}`)}
      </span>
      {action}
    </div>
  );
}

/**
 * Kasten mit dem Kopplungscode. Im Streamer-Modus bleibt er sichtbar, nur der Code ist verdeckt
 * („Code anzeigen“) — ein ganz verschwundener Kasten wirkte vorher wie ein kaputtes Koppeln.
 */
export function DeckPairingCode({ code }: { code: { code: string; expiresAtMs: number } }): React.JSX.Element {
  const { t } = useI18n();
  const streamerMode = useUiStore(s => s.streamerMode);
  const [revealed, setRevealed] = React.useState(false);
  return (
    <div data-testid="deck-pairing-code" className="rounded-xl border p-3">
      {streamerMode && !revealed ? (
        <div className="flex flex-wrap items-center gap-2">
          <code className="text-xl" aria-label={t("deck.codeHidden")}>••••-••••</code>
          <span className="text-caption text-muted-foreground">{t("deck.codeHidden")}</span>
          <Button variant="outline" size="sm" onClick={() => setRevealed(true)}>{t("deck.revealCode")}</Button>
        </div>
      ) : (
        <code className="select-all text-xl">{code.code}</code>
      )}
      <p className="text-caption">{t("deck.codeHint")} {new Date(code.expiresAtMs).toLocaleTimeString()}</p>
    </div>
  );
}

export function DeckConnection({ pairing = false }: { pairing?: boolean }): React.JSX.Element {
  const { t } = useI18n();
  const deck = useDeck();
  const presentation = deckConnectionPresentation(deck);
  const [code, setCode] = React.useState<{ code: string; expiresAtMs: number } | null>(null);
  const [busy, setBusy] = React.useState(false);
  const act = async (unpair: boolean) => {
    setBusy(true);
    try {
      if (unpair) {
        await deckService.unpair();
        setCode(null);
      } else {
        setCode(await deckService.pair());
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const confirmedUnpaired = !deck.error && deck.status?.paired === false;
  return (
    <div className="space-y-2">
      <ConnectionRow
        id="stream-deck"
        label="Stream Deck"
        provider="deck"
        state={presentation.state}
        detail={presentation.state === "connected" ? undefined : t(presentation.detailKey)}
        action={pairing ? (
          <Button variant="outline" size="sm" disabled={busy || !deck.enabled} onClick={() => void act(deck.status?.paired === true)}>
            {t(deck.status?.paired ? "deck.unpair" : "deck.pair")}
          </Button>
        ) : (
          <Button asChild variant="outline" size="sm">
            <Link to={DECK_SETTINGS}>{t(confirmedUnpaired ? "deck.pair" : "deck.settings")}</Link>
          </Button>
        )}
      />
      {pairing && code && !deck.status?.paired ? <DeckPairingCode code={code} key={code.code} /> : null}
      {pairing ? <DeckInstructions /> : null}
    </div>
  );
}

export function DeckHeroHint({ progress }: {
  progress?: (paired: boolean) => React.ReactNode;
} = {}): React.JSX.Element | null {
  const { t } = useI18n();
  const deck = useDeck();
  if (!deck.enabled || deck.dismissed || deck.error || !deck.status || deck.status.paired) return null;
  return (
    <div data-testid="deck-hero-hint" className="tint-gelb flex min-w-0 flex-col gap-2 rounded-xl bg-[var(--tint-f)] py-2 pl-3 pr-2.5 text-[var(--tint-i)]">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
        <p className="flex min-w-0 items-center gap-2 text-[length:13px] font-medium">
          <AlertTriangle aria-hidden="true" className="size-4 shrink-0" />
          {t("deck.hero")}
        </p>
        {progress?.(deck.status.paired)}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Link
          to={DECK_SETTINGS}
          className="inline-flex min-h-8 items-center rounded-lg bg-card px-3 text-xs font-semibold text-[var(--tint-i)] hover:brightness-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {t("deck.pair")}
        </Link>
        <button
          type="button"
          onClick={() => void deck.dismiss().catch(e => toast.error(String(e)))}
          className="inline-flex min-h-8 items-center rounded-lg border border-[var(--tint-b)] bg-transparent px-3 text-xs font-semibold text-[var(--tint-i)] hover:bg-[var(--tint-s)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {t("deck.later")}
        </button>
      </div>
    </div>
  );
}
