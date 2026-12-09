/**
 * Wer über `!clip` zusätzlich lokal speichern darf (Audit H2). Getrennt von der Befehlsregel für `!clip`: Der
 * öffentliche Twitch-Clip kann für alle offen sein, ohne dass Zuschauer auf das Aufnahmelaufwerk schreiben.
 */

import * as React from "react";
import { USER_LEVELS, isUserLevel, type UserLevel } from "@cactus/contracts";
import { FieldHint } from "@/components/ui/field";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { toast } from "@/components/ui/toast";
import { useI18n } from "@/i18n";
import { settingsRepo } from "@/services/database/repositories/settings";
import { DEFAULT_REPLAY_ON_CLIP_ROLE } from "@/services/obs/replay-buffer";

export function ReplayRoleRow(): React.JSX.Element {
  const { t } = useI18n();
  const [role, setRole] = React.useState<UserLevel>(DEFAULT_REPLAY_ON_CLIP_ROLE);
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    let cancelled = false;
    void Promise.resolve(settingsRepo.getAll())
      .then((all) => {
        const stored = all["obs.replayOnClipMinRole"];
        if (!cancelled && isUserLevel(stored)) setRole(stored);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const change = async (next: UserLevel): Promise<void> => {
    setBusy(true);
    try {
      await settingsRepo.set("obs.replayOnClipMinRole", next);
      setRole(next);
      toast.success(t("common.saved"));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("errors.saveFailed"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-2 rounded-2xl border border-border bg-field p-3.5">
      <p className="text-label font-semibold">{t("settings.obs.replayRole")}</p>
      <SegmentedControl<UserLevel>
        ariaLabel={t("settings.obs.replayRole")}
        value={role}
        onChange={(next) => void change(next)}
        options={USER_LEVELS.map((level) => ({ value: level, label: t(`commands.userLevel.${level}`) }))}
        disabled={busy}
        compact
      />
      <FieldHint>{t("settings.obs.replayRoleHint")}</FieldHint>
    </div>
  );
}
