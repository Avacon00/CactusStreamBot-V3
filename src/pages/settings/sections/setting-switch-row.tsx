/**
 * Schalterzeile für eine einzelne boolesche Einstellung (Feldkasten, fetter Name, Hinweis).
 * Speichert sofort; ohne Schreiberfolg bleibt der Schalter, wie er war. Ein Lesefehler lässt ihn aus.
 */

import * as React from "react";
import type { SettingsKey } from "@cactus/contracts";
import { FieldHint, FieldLabel } from "@/components/ui/field";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toast";
import { useI18n } from "@/i18n";
import { settingsRepo } from "@/services/database/repositories/settings";

export function SettingSwitchRow({ settingKey, id, label, hint }: {
  settingKey: SettingsKey;
  id: string;
  label: string;
  hint: string;
}): React.JSX.Element {
  const { t } = useI18n();
  const [enabled, setEnabled] = React.useState(false);
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    let cancelled = false;
    void Promise.resolve(settingsRepo.getAll())
      .then((all) => {
        if (!cancelled) setEnabled(all[settingKey] === true);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [settingKey]);

  const toggle = async (next: boolean): Promise<void> => {
    setBusy(true);
    try {
      await settingsRepo.set(settingKey, next);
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
        <FieldLabel htmlFor={id} className="cursor-pointer font-semibold">{label}</FieldLabel>
        <FieldHint>{hint}</FieldHint>
      </div>
      <Switch id={id} checked={enabled} disabled={busy} onCheckedChange={(v) => void toggle(v)} />
    </div>
  );
}
