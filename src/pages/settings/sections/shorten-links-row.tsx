/**
 * Schalterzeile „Chat-Links automatisch kürzen (is.gd)“ (Prototyp: Erscheinungsbild).
 * Speichert sofort in `chat.shortenLinks`; ohne Schreiberfolg bleibt der Schalter, wie er war.
 * Standardmäßig aus, weil gekürzte Links an den Drittanbieter is.gd gehen.
 */

import * as React from "react";
import { FieldHint, FieldLabel } from "@/components/ui/field";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toast";
import { useI18n } from "@/i18n";
import { settingsRepo } from "@/services/database/repositories/settings";

export function ShortenLinksRow(): React.JSX.Element {
  const { t } = useI18n();
  const [enabled, setEnabled] = React.useState(false);
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    let cancelled = false;
    void Promise.resolve(settingsRepo.getAll())
      .then((all) => {
        if (!cancelled) setEnabled(all["chat.shortenLinks"] === true);
      })
      .catch(() => undefined); // Lesefehler: aus lassen, nichts an Dritte schicken
    return () => {
      cancelled = true;
    };
  }, []);

  const toggle = async (next: boolean): Promise<void> => {
    setBusy(true);
    try {
      await settingsRepo.set("chat.shortenLinks", next);
      setEnabled(next);
      toast.success(t("common.saved"));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("errors.saveFailed"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex items-center justify-between gap-3 rounded-2xl border border-border bg-field p-3.5">
      <div>
        <FieldLabel htmlFor="chat-shorten-links" className="cursor-pointer font-semibold">
          {t("settings.appearance.shortenLinks")}
        </FieldLabel>
        <FieldHint>{t("settings.appearance.shortenLinksHint")}</FieldHint>
      </div>
      <Switch id="chat-shorten-links" checked={enabled} disabled={busy} onCheckedChange={(v) => void toggle(v)} />
    </div>
  );
}
