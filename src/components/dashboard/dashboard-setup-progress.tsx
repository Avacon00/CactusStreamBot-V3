import * as React from "react";
import type { GatewayInfo, OverlayPairing, RewardMapping, SettingsValue, Sound } from "@cactus/contracts";
import { useI18n } from "@/i18n";
import { settingsRepo } from "@/services/database/repositories/settings";
import { rewardsRepo } from "@/services/database/repositories/rewards";
import { soundsRepo } from "@/services/database/repositories/sounds";
import { isStalePairing } from "@/services/gateway";
import { useConnectionStore } from "@/stores/useConnectionStore";
import { useOverlayStore } from "@/stores/useOverlayStore";

export interface SetupEvidence {
  twitchReady: boolean;
  obsReady: boolean;
  deckPaired: boolean;
  gateway: GatewayInfo | null;
  pairings: readonly OverlayPairing[];
  settings: Record<string, SettingsValue> | null;
  rewards: readonly RewardMapping[] | null;
  sounds: readonly Sound[] | null;
}

type CheckId = "twitch" | "deck" | "obs" | "overlays" | "rewards" | "music";
/** Readiness evidence, not a claim that OBS sources exist or media is playing. */
export function dashboardSetupChecks(e: SetupEvidence): Array<{ id: CheckId; ready: boolean | null }> {
  const paired = (route?: string) => e.gateway?.running === true && e.pairings.some(p =>
    (route ? p.route === route : !["remote", "music", "audio"].includes(p.route)) && !isStalePairing(p, e.gateway));
  const text = (key: string) => typeof e.settings?.[key] === "string" && (e.settings[key] as string).trim() !== "";
  const music = e.settings === null ? null : e.settings["songrequests.enabled"] === true && (
    e.settings["songrequests.musicMode"] === "lastfm"
      ? text("songrequests.lastfmUser") && text("songrequests.lastfmApiKey")
      : e.settings["songrequests.musicMode"] === "off" ? false
        : e.settings["songrequests.playbackTarget"] === "app" ? true
          : !e.obsReady ? false : e.gateway === null ? null : paired("music")
  );
  return [
    { id: "twitch", ready: e.twitchReady },
    { id: "deck", ready: e.deckPaired },
    { id: "obs", ready: e.obsReady },
    { id: "overlays", ready: e.gateway === null ? null : paired() },
    { id: "rewards", ready: e.sounds === null || e.rewards === null ? null : e.rewards.some(r =>
      r.enabled && r.kind === "sound" && r.rewardId.trim() !== "" && e.sounds?.some(s => s.enabled && s.id === r.soundId)) },
    { id: "music", ready: music },
  ];
}

export function DashboardSetupProgress({ deckPaired }: { deckPaired: boolean }): React.JSX.Element {
  const { t } = useI18n();
  const twitchReady = useConnectionStore(s => s.twitch.chat.state === "connected" && s.twitch.api.state === "connected" && s.twitch.events.state === "connected");
  const obsReady = useConnectionStore(s => s.obs.state === "connected");
  const cachedGateway = useOverlayStore(s => s.gateway);
  const gatewayError = useOverlayStore(s => s.error);
  const gateway = gatewayError ? null : cachedGateway;
  const pairings = useOverlayStore(s => s.pairings);
  const [data, setData] = React.useState<Pick<SetupEvidence, "settings" | "sounds" | "rewards">>({ settings: null, sounds: null, rewards: null });
  React.useEffect(() => {
    let alive = true;
    let busy = false;
    const refresh = async () => {
      if (busy || document.visibilityState === "hidden") return;
      busy = true;
      try {
        const [settings, sounds, rewards] = await Promise.allSettled([settingsRepo.getAll(), soundsRepo.list(), rewardsRepo.list()]);
        if (alive) setData({
          settings: settings.status === "fulfilled" ? settings.value : null,
          sounds: sounds.status === "fulfilled" ? sounds.value : null,
          rewards: rewards.status === "fulfilled" ? rewards.value : null,
        });
      } finally { busy = false; }
    };
    void refresh();
    const timer = setInterval(() => void refresh(), 30_000);
    return () => { alive = false; clearInterval(timer); };
  }, []);
  const checks = dashboardSetupChecks({ ...data, twitchReady, obsReady, deckPaired, gateway, pairings });
  const completed = checks.filter(c => c.ready === true).length;
  const unknown = checks.filter(c => c.ready === null).length;
  const label = t("dashboard.setupProgress.count", { completed, total: checks.length });
  const summary = t("dashboard.setupProgress.summary", { completed, total: checks.length });
  const details = checks.map(c => `${t(`dashboard.setupProgress.${c.id}`)}: ${t(c.ready === null ? "dashboard.setupProgress.unknown" : c.ready ? "dashboard.setupProgress.ready" : "dashboard.setupProgress.open")}`).join(" · ");
  return (
    <span role="img" aria-label={`${summary}. ${details}`} title={`${summary}${unknown ? ` · ${t("dashboard.setupProgress.unknownCount", { count: unknown })}` : ""}. ${details}`} className="inline-flex flex-wrap items-center gap-1.5 text-xs font-semibold">
      <span aria-hidden="true" className="inline-flex gap-1">
        {checks.map(c => <span key={c.id} data-setup-check={c.id} data-state={c.ready === null ? "unknown" : c.ready ? "ready" : "open"}
          className={`size-2 rounded-full border border-current ${c.ready ? "bg-current" : c.ready === null ? "border-dashed opacity-60" : "bg-transparent"}`} />)}
      </span>
      <span aria-hidden="true">{label}</span>
    </span>
  );
}
