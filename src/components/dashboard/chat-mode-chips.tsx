/**
 * Chat-Chips unter dem Chat-Kopf (Prototyp „Chat“): Slow-Modus, Nur Abonnenten, Shield-Modus.
 * Jeder Chip zeigt den echten Twitch-Zustand und schaltet ihn per Klick um.
 */

import * as React from "react";
import { Check } from "lucide-react";
import { useI18n } from "@/i18n";
import { twitchErrorText } from "@/services/twitch/error-text";
import { cn } from "@/lib/utils";
import { useChatSettingsStore } from "@/stores/useChatSettingsStore";
import { useTwitchModerationStore } from "@/stores/useTwitchModerationStore";

function Chip({
  active,
  busy,
  label,
  onClick,
}: {
  active: boolean;
  busy: boolean;
  label: string;
  onClick: () => void;
}): React.JSX.Element {
  return (
    <button
      type="button"
      aria-pressed={active}
      disabled={busy}
      onClick={onClick}
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-semibold transition-colors disabled:opacity-60",
        active
          ? "border-[var(--chip-on-b)] bg-[var(--chip-on-f)] text-[var(--chip-on-i)]"
          : "border-border bg-transparent text-muted-foreground hover:text-foreground",
      )}
    >
      {active ? <Check aria-hidden="true" className="size-3" /> : null}
      {label}
    </button>
  );
}

export function ChatModeChips(): React.JSX.Element | null {
  const { t } = useI18n();
  const settings = useChatSettingsStore((s) => s.settings);
  const busyKey = useChatSettingsStore((s) => s.busyKey);
  const error = useChatSettingsStore((s) => s.error);
  const load = useChatSettingsStore((s) => s.load);
  const toggle = useChatSettingsStore((s) => s.toggle);
  const shieldActive = useTwitchModerationStore((s) => s.shieldActive);
  const toggleShield = useTwitchModerationStore((s) => s.toggleShieldMode);
  const refreshLive = useTwitchModerationStore((s) => s.refreshLiveState);
  const [shieldBusy, setShieldBusy] = React.useState(false);

  React.useEffect(() => {
    void load();
    if (useTwitchModerationStore.getState().shieldActive === null) void refreshLive();
  }, [load, refreshLive]);

  if (!settings) {
    return error ? (
      <p className="text-meta text-muted-foreground" title={error}>
        {t("dashboard.chat.modes.unavailable")}
      </p>
    ) : null;
  }

  const onOff = (on: boolean): string => t(on ? "dashboard.chat.modes.on" : "dashboard.chat.modes.off");
  return (
    <div className="chat-mode-chips flex flex-wrap gap-2" role="group" aria-label={t("dashboard.chat.modes.label")}>
      <Chip
        active={settings.slowMode}
        busy={busyKey === "slowMode"}
        label={`${t("dashboard.chat.modes.slow")} · ${
          settings.slowMode ? t("dashboard.chat.modes.seconds", { sec: settings.slowModeWaitSec ?? 0 }) : onOff(false)
        }`}
        onClick={() => void toggle("slowMode")}
      />
      <Chip
        active={settings.subscriberMode}
        busy={busyKey === "subscriberMode"}
        label={`${t("dashboard.chat.modes.subscribers")} · ${onOff(settings.subscriberMode)}`}
        onClick={() => void toggle("subscriberMode")}
      />
      {shieldActive !== null ? (
        <Chip
          active={shieldActive}
          busy={shieldBusy}
          label={`${t("dashboard.chat.modes.shield")} · ${onOff(shieldActive)}`}
          onClick={() => {
            setShieldBusy(true);
            void toggleShield(!shieldActive).finally(() => setShieldBusy(false));
          }}
        />
      ) : null}
      {error ? (
        <span role="alert" className="text-meta text-destructive-text">
          {twitchErrorText(error, t)}
        </span>
      ) : null}
    </div>
  );
}
