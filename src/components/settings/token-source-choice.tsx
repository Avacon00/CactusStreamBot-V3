/**
 * Herkunft eines manuell eingefügten Twitch-Tokens (Konten und Einrichtungsassistent).
 * Die Wahl entscheidet, an wen das Refresh-Token beim Erneuern geht, und hat deshalb keine Vorauswahl.
 */

import { SegmentedControl } from "@/components/ui/segmented-control";
import { useI18n } from "@/i18n";
import type { TwitchTokenSource } from "@/services/twitch/auth";
import { statusText } from "@/lib/status-text";

export function TokenSourceChoice({
  value,
  onChange,
  disabled = false,
}: {
  value: TwitchTokenSource | "";
  onChange: (next: TwitchTokenSource) => void;
  disabled?: boolean;
}): React.JSX.Element {
  const { t } = useI18n();
  return (
    <div className="space-y-1.5">
      <p className="text-label font-semibold">{t("settings.accounts.manual.source")}</p>
      <SegmentedControl<TwitchTokenSource | "">
        ariaLabel={t("settings.accounts.manual.source")}
        value={value}
        onChange={(next) => {
          if (next !== "") onChange(next);
        }}
        options={[
          { value: "twitchtokengenerator", label: t("settings.accounts.manual.sourceGenerator") },
          { value: "device", label: t("settings.accounts.manual.sourceOwnApp") },
        ]}
        disabled={disabled}
        compact
      />
      <p className="text-caption text-muted-foreground">{t("settings.accounts.manual.sourceHint")}</p>
    </div>
  );
}

/** Meldung für einen gescheiterten Token-Import; die Herkunftsabweisung in der App-Sprache. */
export function tokenImportError(error: unknown, t: (key: string) => string): string {
  if (error instanceof Error && error.name === "TwitchTokenOriginError") {
    return t("settings.accounts.manual.originMismatch");
  }
  return statusText(t, error instanceof Error ? error.message : String(error));
}
