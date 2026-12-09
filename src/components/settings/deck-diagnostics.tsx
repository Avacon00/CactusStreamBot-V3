/**
 * Deck-Diagnose und „Stream Deck reparieren“ (Prototyp: Hilfe & Diagnose).
 *
 * Alle Zeilen zeigen echte Werte: Gateway-Zustand und Port aus `gateway_info`, Kopplung, Plugin-Kontakt
 * und letzter Kontakt aus `deck_status`, Integration aus `devices.deck.enabled`. Der Befund wird nur aus
 * diesen Werten abgeleitet; fehlt ein Wert, steht „unbekannt“, nie ein geratener Zustand.
 *
 * „Reparieren“ = die bisherige Kopplung entwerten und einen neuen Code erzeugen (nötig, wenn das Plugin
 * den Token verloren hat oder neu installiert wurde). Es wird vorher bestätigt, weil das Plugin danach neu
 * gekoppelt werden muss.
 */

import { DeckInstructions } from "@/components/settings/deck-instructions";
import * as React from "react";
import type { GatewayInfo } from "@cactus/contracts";
import { Button } from "@/components/ui/button";
import { DeckPairingCode } from "@/components/dashboard/deck-connection";
import { toast } from "@/components/ui/toast";
import { useDeck } from "@/hooks/use-deck";
import { useI18n } from "@/i18n";
import { gatewayService } from "@/services/gateway";
import { deckService } from "@/services/devices/deck";
import type { DeckStatus } from "@/services/devices/deck";

export type DeckDiagnosis =
  | "unknown"
  | "gateway-stopped"
  | "integration-off"
  | "not-paired"
  | "plugin-offline"
  | "ok";

/** Reine Ableitung des Befunds; die Reihenfolge ist die Reihenfolge der Ursachen (Gateway vor Kopplung vor Plugin). */
export function deckDiagnosis(input: {
  gateway: GatewayInfo | null;
  status: DeckStatus | null;
  enabled: boolean | null;
}): DeckDiagnosis {
  const { gateway, status, enabled } = input;
  if (gateway === null || status === null || enabled === null) return "unknown";
  if (!gateway.running) return "gateway-stopped";
  if (!enabled) return "integration-off";
  if (!status.paired) return "not-paired";
  return status.connected ? "ok" : "plugin-offline";
}

/** „vor 5 s“, „vor 3 min“, „vor 2 h“, „vor 4 Tagen“ — als Text-Schlüssel plus Zahl. */
export function ageParts(seconds: number): { unit: "seconds" | "minutes" | "hours" | "days"; value: number } {
  if (seconds < 60) return { unit: "seconds", value: seconds };
  if (seconds < 3600) return { unit: "minutes", value: Math.floor(seconds / 60) };
  if (seconds < 86_400) return { unit: "hours", value: Math.floor(seconds / 3600) };
  return { unit: "days", value: Math.floor(seconds / 86_400) };
}

function Row({ label, value, tone }: { label: string; value: string; tone?: "good" | "bad" | "neutral" }): React.JSX.Element {
  const color = tone === "good" ? "text-success-text" : tone === "bad" ? "text-destructive-text" : "text-muted-foreground";
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 px-3 py-2">
      <dt className="text-label">{label}</dt>
      <dd className={`text-caption ${color}`}>{value}</dd>
    </div>
  );
}

export function DeckDiagnostics(): React.JSX.Element {
  const { t } = useI18n();
  const deck = useDeck();
  const [gateway, setGateway] = React.useState<GatewayInfo | null>(null);
  const [gatewayError, setGatewayError] = React.useState(false);
  const [confirming, setConfirming] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [code, setCode] = React.useState<{ code: string; expiresAtMs: number } | null>(null);

  const refreshGateway = React.useCallback(async () => {
    try {
      setGateway(await gatewayService.getInfo());
      setGatewayError(false);
    } catch {
      setGateway(null);
      setGatewayError(true);
    }
  }, []);

  React.useEffect(() => {
    void refreshGateway();
  }, [refreshGateway]);

  const status = deck.error ? null : deck.status;
  const diagnosis = deckDiagnosis({ gateway, status, enabled: deck.error || deck.status === null ? null : deck.enabled });

  const repair = async (): Promise<void> => {
    setBusy(true);
    setConfirming(false);
    try {
      // Ohne laufendes Gateway gibt es keinen Code, den ein Plugin einlösen könnte.
      if (!gateway?.running) await gatewayService.start();
      try {
        await deckService.unpair();
      } catch (err) {
        // „nicht gekoppelt“ ist hier kein Fehler: es gab nichts zu entwerten.
        if (!(err instanceof Error && err.message.includes("not-paired"))) throw err;
      }
      setCode(await deckService.pair());
      await refreshGateway();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const age = status?.lastSeenSecs != null ? ageParts(status.lastSeenSecs) : null;
  const gatewayValue = gatewayError
    ? t("support.deck.unknown")
    : gateway === null
      ? t("common.loading")
      : gateway.running
        ? t("support.deck.gatewayRunning", { port: String(gateway.port ?? "?") })
        : t("support.deck.gatewayStopped");

  return (
    <div className="space-y-3 rounded-2xl border border-border bg-field p-3.5" data-testid="deck-diagnostics">
      <div>
        <p className="text-sm font-semibold">{t("support.deck.title")}</p>
        <p className="text-caption text-muted-foreground">{t("support.deck.hint")}</p>
      </div>

      <dl className="divide-y divide-border rounded-2xl border border-border bg-card">
        <Row
          label={t("support.deck.gateway")}
          value={gatewayValue}
          tone={gateway === null ? "neutral" : gateway.running ? "good" : "bad"}
        />
        <Row
          label={t("support.deck.integration")}
          value={deck.error || deck.status === null ? t("support.deck.unknown") : deck.enabled ? t("support.deck.on") : t("support.deck.off")}
          tone={deck.error || deck.status === null ? "neutral" : deck.enabled ? "good" : "bad"}
        />
        <Row
          label={t("support.deck.pairing")}
          value={status === null ? t("support.deck.unknown") : status.paired ? t("support.deck.paired") : t("support.deck.notPaired")}
          tone={status === null ? "neutral" : status.paired ? "good" : "bad"}
        />
        <Row
          label={t("support.deck.plugin")}
          value={status === null ? t("support.deck.unknown") : !status.paired ? t("support.deck.none") : status.connected ? t("support.deck.online") : t("support.deck.offline")}
          tone={status === null || !status.paired ? "neutral" : status.connected ? "good" : "bad"}
        />
        <Row
          label={t("support.deck.lastContact")}
          value={age === null ? t("support.deck.never") : t(`support.deck.ago.${age.unit}`, { count: String(age.value) })}
        />
        <Row label={t("support.deck.ports")} value={t("support.deck.portsValue")} />
      </dl>

      <p className="text-caption" role="status" data-testid="deck-diagnosis">
        {t(`support.deck.diagnosis.${diagnosis}`)}
      </p>

      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" size="sm" disabled={busy} onClick={() => void refreshGateway()}>
          {t("support.deck.recheck")}
        </Button>
        {confirming ? (
          <>
            <span className="text-caption text-muted-foreground">{t("support.deck.repairConfirm")}</span>
            <Button variant="destructive" size="sm" busy={busy} onClick={() => void repair()}>
              {t("support.deck.repairYes")}
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setConfirming(false)}>
              {t("common.cancel")}
            </Button>
          </>
        ) : (
          <Button size="sm" busy={busy} disabled={busy} onClick={() => setConfirming(true)}>
            {t("support.deck.repair")}
          </Button>
        )}
      </div>

      {code && status?.paired !== true ? (
        <div className="space-y-1">
          <DeckPairingCode code={code} key={code.code} />
          <DeckInstructions />
        </div>
      ) : null}
    </div>
  );
}
