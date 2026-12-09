import * as React from "react";
import { CollapsibleSection } from "@/components/ui/collapsible-section";
import { Switch } from "@/components/ui/switch";
import { useI18n } from "@/i18n";
import { OVERLAY_EVENT_KINDS, useOverlayRules } from "@/services/overlays/event-scheduler";

export function OverlayPriorityRules(): React.JSX.Element {
  const { t } = useI18n();
  const { enabled, priorities, setEnabled, setPriority } = useOverlayRules();
  return (
    <CollapsibleSection id="ov-priority-rules" className="mb-4" tint="lila" defaultOpen={false}
      title={t("overlays.priority.title")} subtitle={t("overlays.priority.subtitle")}>
      <label className="flex items-center gap-2 text-label">
        <Switch checked={enabled} onCheckedChange={setEnabled} />
        {t("overlays.priority.enabled")}
      </label>
      <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-5">
        {OVERLAY_EVENT_KINDS.map(kind => (
          <label key={kind} className="grid min-w-0 gap-1 text-caption">
            {t(`overlays.priority.kinds.${kind}`)}
            <select className="rounded-md border border-input bg-field px-3 py-2 text-foreground" value={priorities[kind]}
              onChange={event => setPriority(kind, Number(event.target.value))}>
              {[5, 4, 3, 2, 1].map(priority => <option key={priority} value={priority}>{priority}</option>)}
            </select>
          </label>
        ))}
      </div>
      <p className="mt-2 text-caption text-muted-foreground">{t("overlays.priority.hint")}</p>
    </CollapsibleSection>
  );
}
