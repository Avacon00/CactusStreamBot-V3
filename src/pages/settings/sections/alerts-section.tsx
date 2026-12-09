/**
 * Alerts-Section (16.11.2026, V2-Portierung): Einstellungen je Alert-Art —
 * an/aus, Darstellung, eigene Dateien, Textvorlage, Standzeit — und ein
 * Test-Button, der den Alert mit genau diesen Einstellungen an das
 * OBS-Overlay schickt. Abo, Resub und Geschenk-Abos haben zusätzlich je
 * Stufe optionale eigene Einstellungen (alert-variant-fields.tsx).
 *
 * Speichert Änderungen unter `alerts.types`. Textvorlagen bleiben bis zum
 * Speichern ein Entwurf. Sound/Bild werden wie Soundboard-Sounds in den
 * App-Medienordner kopiert; das Overlay lädt sie über den Gateway.
 */

import * as React from "react";
import { Link } from "react-router";
import { ExternalLink, FlaskConical, ImageIcon, Music2, Pause, Play, SkipForward, Trash2, Video } from "lucide-react";
import {
  ALERT_KINDS,
  ALERT_TIERS,
  alertTierLabel,
  parseAlertsConfig,
  TIERED_ALERT_KINDS,
  type AlertKind,
  type AlertsConfig,
  type AlertTier,
  type AlertTypeConfig,
  type AlertVariantConfig,
} from "@cactus/contracts";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toast";
import { controlAlertQueue, isAlertQueuePaused, sendTestAlert, type AlertQueueAction } from "@/hooks/use-overlays";
import { useI18n } from "@/i18n";
import { settingsRepo } from "@/services/database/repositories/settings";
import { soundboardService } from "@/services/soundboard";
import { useRegisterDirty } from "@/stores/useUnsavedStore";
import { AlertVariantFields, type AlertMediaField } from "./alert-variant-fields";

/** Ein Design: die Alert-Art selbst oder eine ihrer Abo-Stufen. */
type VariantKey = AlertKind | `${AlertKind}:${AlertTier}`;

const VARIANT_KEYS: VariantKey[] = [
  ...ALERT_KINDS,
  ...TIERED_ALERT_KINDS.flatMap((kind) => ALERT_TIERS.map((tier): VariantKey => `${kind}:${tier}`)),
];

function variantKey(kind: AlertKind, tier: AlertTier | null): VariantKey {
  return tier === null ? kind : `${kind}:${tier}`;
}

function splitKey(key: VariantKey): [AlertKind, AlertTier | null] {
  const [kind, tier] = key.split(":") as [AlertKind, AlertTier | undefined];
  return [kind, tier ?? null];
}

/** Gespeichertes Design; `undefined`, wenn die Stufe keine eigene Einstellung hat. */
function variantOf(config: AlertsConfig, key: VariantKey): AlertVariantConfig | undefined {
  const [kind, tier] = splitKey(key);
  return tier === null ? config[kind] : config[kind].tiers?.[tier];
}

function patchVariant(config: AlertsConfig, key: VariantKey, patch: Partial<AlertVariantConfig>): AlertsConfig {
  const [kind, tier] = splitKey(key);
  const item = config[kind];
  if (tier === null) return { ...config, [kind]: { ...item, ...patch } };
  const variant = item.tiers?.[tier];
  if (!variant) return config;
  return { ...config, [kind]: { ...item, tiers: { ...item.tiers, [tier]: { ...variant, ...patch } } } };
}

export function AlertsSection(): React.JSX.Element {
  const { t } = useI18n();
  const [config, setConfig] = React.useState<AlertsConfig | null>(null);
  const persisted = React.useRef<AlertsConfig | null>(null);
  const pendingSave = React.useRef(Promise.resolve(true));
  const [loadError, setLoadError] = React.useState(false);
  const [busyKind, setBusyKind] = React.useState<AlertKind | null>(null);
  const [open, setOpen] = React.useState<AlertKind | null>(null);
  const [drafts, setDrafts] = React.useState<Partial<Record<VariantKey, string>>>({});
  const [tabs, setTabs] = React.useState<Partial<Record<AlertKind, AlertTier | null>>>({});
  const [queuePaused, setQueuePaused] = React.useState(isAlertQueuePaused);
  const [queueBusy, setQueueBusy] = React.useState(false);

  React.useEffect(() => {
    let cancelled = false;
    const applyLoadedConfig = (next: AlertsConfig): void => {
      persisted.current = next;
      setConfig(next);
    };
    settingsRepo
      .getAll()
      .then((all) => {
        if (!cancelled) applyLoadedConfig(parseAlertsConfig(all["alerts.types"]));
      })
      .catch(() => {
        if (!cancelled) {
          setLoadError(true);
          applyLoadedConfig(parseAlertsConfig(undefined));
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const persist = (
    update: (current: AlertsConfig) => AlertsConfig,
    busyFor?: AlertKind,
  ): Promise<boolean> => {
    // Jede Änderung schreibt denselben DB-Schlüssel. Ein Guard-Save muss auf
    // einen laufenden Medien-/Blur-Save warten und dessen Bestand mitnehmen.
    const write = pendingSave.current.then(async () => {
      const current = persisted.current;
      if (!current) return false;
      if (busyFor) setBusyKind(busyFor);
      try {
        const next = update(current);
        await settingsRepo.set("alerts.types", next as unknown as Record<string, unknown>);
        persisted.current = next;
        setConfig(next);
        toast.success(t("common.saved"));
        return true;
      } catch (err) {
        toast.error(err instanceof Error ? err.message : t("errors.saveFailed"));
        return false;
      } finally {
        if (busyFor) setBusyKind(null);
      }
    });
    pendingSave.current = write;
    return write;
  };

  const save = (kind: AlertKind, patch: Partial<AlertTypeConfig>): Promise<boolean> =>
    persist((current) => ({ ...current, [kind]: { ...current[kind], ...patch } }), kind);

  const saveVariant = (key: VariantKey, patch: Partial<AlertVariantConfig>): Promise<boolean> =>
    persist((current) => patchVariant(current, key, patch), splitKey(key)[0]);

  /** Die Stufe startet als Kopie der Einstellung der Art. */
  const createTier = (kind: AlertKind, tier: AlertTier): Promise<boolean> =>
    persist((current) => {
      const { enabled: _enabled, tiers, ...base } = current[kind];
      return { ...current, [kind]: { ...current[kind], tiers: { ...tiers, [tier]: base } } };
    }, kind);

  const removeTier = async (kind: AlertKind, tier: AlertTier): Promise<void> => {
    const ok = await persist((current) => {
      const { tiers, ...item } = current[kind];
      const rest = { ...tiers };
      delete rest[tier];
      return { ...current, [kind]: Object.keys(rest).length > 0 ? { ...item, tiers: rest } : item };
    }, kind);
    if (ok) {
      setDrafts((current) => {
        const next = { ...current };
        delete next[variantKey(kind, tier)];
        return next;
      });
    }
  };

  const changedTemplates = (source: AlertsConfig, keys: readonly VariantKey[]): VariantKey[] =>
    keys.filter((key) => {
      const variant = variantOf(source, key);
      return variant !== undefined && drafts[key] !== undefined && drafts[key] !== variant.template;
    });

  const saveTemplates = async (only?: readonly VariantKey[]): Promise<boolean> => {
    const keys = config === null ? [] : changedTemplates(config, only ?? VARIANT_KEYS);
    if (keys.length === 0) return true;
    const ok = await persist((current) => {
      let next = current;
      for (const key of keys) {
        const template = drafts[key];
        if (template !== undefined) next = patchVariant(next, key, { template: template.trim() });
      }
      return next;
    }, only?.[0] ? splitKey(only[0])[0] : undefined);
    if (ok) {
      setDrafts((current) => {
        const next = { ...current };
        for (const key of keys) {
          if (current[key] === drafts[key]) delete next[key];
        }
        return next;
      });
    }
    return ok;
  };

  useRegisterDirty(
    "settings.alerts.templates",
    config !== null && changedTemplates(config, VARIANT_KEYS).length > 0,
    { onSave: () => saveTemplates(), onReset: () => setDrafts({}) },
  );

  const pickMedia = async (key: VariantKey, field: AlertMediaField): Promise<void> => {
    try {
      const picked =
        field === "soundPath"
          ? await soundboardService.pickSoundFile()
          : field === "imagePath"
            ? await soundboardService.pickImageFile()
            : await soundboardService.pickOverlayVideo();
      if (picked === null) return;
      const imported =
        field === "videoPath"
          ? await soundboardService.importOverlayVideo(picked)
          : await soundboardService.importOverlayMedia(picked);
      await saveVariant(key, { [field]: imported });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      toast.error(message.includes("32 MiB") ? t("settings.alerts.fileTooLarge") : message);
    }
  };

  const runQueue = async (action: AlertQueueAction): Promise<void> => {
    setQueueBusy(true);
    try {
      await controlAlertQueue(action);
      if (action === "pause") setQueuePaused(true);
      if (action === "resume") setQueuePaused(false);
      toast.success(t(`settings.alerts.queue.done.${action}`));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setQueueBusy(false);
    }
  };

  const runTest = async (kind: AlertKind, tier: AlertTier | null): Promise<void> => {
    // Der getippte Text gehört zum Test: erst speichern, dann senden. Eine Stufe ohne eigene
    // Einstellung nutzt die der Art, deshalb zählt auch deren Entwurf.
    if (!(await saveTemplates(tier === null ? [kind] : [variantKey(kind, tier), kind]))) return;
    setBusyKind(kind);
    try {
      await sendTestAlert(kind, t(`settings.alerts.kinds.${kind}`), t("settings.alerts.testMessage"), tier);
      toast.success(t("settings.alerts.testSent"));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyKind(null);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-card-title">{t("settings.alerts.title")}</h2>
        <Button asChild variant="outline" size="sm">
          <Link to="/overlays">
            <ExternalLink aria-hidden="true" className="size-3.5" />
            {t("settings.alerts.overlayLink")}
          </Link>
        </Button>
      </div>
      <p className="text-caption text-muted-foreground">{t("settings.alerts.intro")}</p>
      {loadError ? <Alert variant="warning">{t("settings.alerts.loadError")}</Alert> : null}
      <Card>
        <CardHeader>
          <CardTitle>{t("settings.alerts.queue.title")}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2">
          <p className="text-caption text-muted-foreground">{t("settings.alerts.queue.hint")}</p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" variant="outline" disabled={queueBusy} onClick={() => void runQueue(queuePaused ? "resume" : "pause")}>
              {queuePaused ? <Play aria-hidden="true" className="size-3.5" /> : <Pause aria-hidden="true" className="size-3.5" />}
              {queuePaused ? t("settings.alerts.queue.resume") : t("settings.alerts.queue.pause")}
            </Button>
            <Button type="button" size="sm" variant="outline" disabled={queueBusy} onClick={() => void runQueue("skip")}>
              <SkipForward aria-hidden="true" className="size-3.5" />
              {t("settings.alerts.queue.skip")}
            </Button>
            <Button type="button" size="sm" variant="outline" disabled={queueBusy} onClick={() => void runQueue("clear")}>
              <Trash2 aria-hidden="true" className="size-3.5" />
              {t("settings.alerts.queue.clear")}
            </Button>
          </div>
          {queuePaused ? <p role="status" className="text-caption font-medium text-warning-text">{t("settings.alerts.queue.pausedNote")}</p> : null}
        </CardContent>
      </Card>
      {/* Ziel des Direktlinks „Alert Customizer“: steht schon, bevor die Einstellungen geladen sind. */}
      <Card id="alert-types" tabIndex={-1} aria-labelledby="alert-types-title" className="scroll-mt-4">
        <CardHeader>
          <CardTitle id="alert-types-title">{t("settings.alerts.typesTitle")}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2">
            {config === null ? null : ALERT_KINDS.map((kind) => {
              const item = config[kind];
              const expanded = open === kind;
              const busy = busyKind === kind;
              const tiered = TIERED_ALERT_KINDS.includes(kind);
              const tier = expanded && tiered ? (tabs[kind] ?? null) : null;
              const key = variantKey(kind, tier);
              const variant = variantOf(config, key);
              const tierName = tier === null ? "" : alertTierLabel(tier);
              return (
                <div key={kind} className="rounded-2xl border border-border bg-field" data-testid={`alert-kind-${kind}`}>
                  <div className="flex flex-wrap items-center gap-3 p-3">
                    <Switch
                      id={`alert-${kind}-enabled`}
                      checked={item.enabled}
                      disabled={busy}
                      aria-label={t("settings.alerts.enabledFor", { kind: t(`settings.alerts.kinds.${kind}`) })}
                      onCheckedChange={(v) => void save(kind, { enabled: v })}
                    />
                    <span className="min-w-0 flex-1 font-medium">{t(`settings.alerts.kinds.${kind}`)}</span>
                    <span className="flex items-center gap-2 text-caption text-muted-foreground">
                      {item.soundPath ? <Music2 aria-label={t("settings.alerts.hasSound")} className="size-4" /> : null}
                      {item.imagePath ? <ImageIcon aria-label={t("settings.alerts.hasImage")} className="size-4" /> : null}
                      {item.videoPath ? <Video aria-label={t("settings.alerts.hasVideo")} className="size-4" /> : null}
                    </span>
                    <Button type="button" size="sm" variant="outline" busy={busy} onClick={() => void runTest(kind, tier)}>
                      <FlaskConical aria-hidden="true" className="size-3.5" />
                      {t("settings.alerts.test")}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      aria-expanded={expanded}
                      onClick={() => setOpen(expanded ? null : kind)}
                    >
                      {expanded ? t("settings.alerts.collapse") : t("settings.alerts.edit")}
                    </Button>
                  </div>
                  {expanded ? (
                    <div className="space-y-4 border-t border-border p-3">
                      {tiered ? (
                        <div className="space-y-1.5">
                          <SegmentedControl
                            compact
                            ariaLabel={t("settings.alerts.tiers.label")}
                            value={tier ?? "default"}
                            options={[
                              { value: "default" as const, label: t("settings.alerts.tiers.default") },
                              ...ALERT_TIERS.map((value) => ({
                                value,
                                label: t("settings.alerts.tiers.tier", { tier: alertTierLabel(value) }),
                              })),
                            ]}
                            onChange={(next) => setTabs((current) => ({ ...current, [kind]: next === "default" ? null : next }))}
                          />
                          <p className="text-caption text-muted-foreground">{t("settings.alerts.tiers.prime")}</p>
                        </div>
                      ) : null}
                      {tier !== null ? (
                        <div className="flex flex-wrap items-center gap-2">
                          {variant === undefined ? (
                            <>
                              <p className="text-sm">{t("settings.alerts.tiers.usesDefault", { tier: tierName })}</p>
                              <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void createTier(kind, tier)}>
                                {t("settings.alerts.tiers.create", { tier: tierName })}
                              </Button>
                            </>
                          ) : (
                            <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => void removeTier(kind, tier)}>
                              {t("settings.alerts.tiers.remove")}
                            </Button>
                          )}
                        </div>
                      ) : null}
                      {variant === undefined ? null : (
                        <AlertVariantFields
                          key={key}
                          idPrefix={`alert-${key.replace(":", "-")}`}
                          kind={kind}
                          tier={tier}
                          value={variant}
                          busy={busy}
                          draft={drafts[key] ?? variant.template}
                          onDraft={(template) => setDrafts((current) => ({ ...current, [key]: template }))}
                          onSaveTemplate={() => void saveTemplates([key])}
                          onPick={(field) => void pickMedia(key, field)}
                          onSave={(patch) => void saveVariant(key, patch)}
                        />
                      )}
                    </div>
                  ) : null}
                </div>
              );
            })}
        </CardContent>
      </Card>
    </div>
  );
}
