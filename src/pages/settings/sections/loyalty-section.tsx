import * as React from "react";
import { Plus, Trash2 } from "lucide-react";
import type { LoyaltyShopItem } from "@cactus/contracts";
import { formatNumber } from "@cactus/core";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Field, FieldError, FieldHint, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toast";
import { useI18n } from "@/i18n";
import { loyaltyService, type LoyaltyConfig } from "@/services/community/loyalty";
import { useSoundsStore } from "@/stores/useSoundsStore";
import { useRegisterDirty } from "@/stores/useUnsavedStore";

const SELECT_CLASS = "h-11 w-full min-w-0 rounded-xl border border-input bg-field px-3 text-label hover:border-primary disabled:opacity-50";

export function LoyaltySection(): React.JSX.Element {
  const { t, lang } = useI18n();
  const [savedConfig, setSavedConfig] = React.useState<LoyaltyConfig | null>(null);
  const [enabled, setEnabled] = React.useState(false);
  const [points, setPoints] = React.useState("");
  const [items, setItems] = React.useState<LoyaltyShopItem[]>([]);
  const [shopEnabled, setShopEnabled] = React.useState(true);
  const [soundId, setSoundId] = React.useState("");
  const sounds = useSoundsStore((state) => state.items);
  const [code, setCode] = React.useState("");
  const [title, setTitle] = React.useState("");
  const [cost, setCost] = React.useState("");
  const [deleteTarget, setDeleteTarget] = React.useState<LoyaltyShopItem | null>(null);
  const [loadFailed, setLoadFailed] = React.useState(false);
  const [loadAttempt, setLoadAttempt] = React.useState(0);
  const [busy, setBusy] = React.useState<"config" | "shop" | null>(null);

  React.useEffect(() => {
    let active = true;
    void Promise.all([loyaltyService.getConfig(), loyaltyService.getShop()]).then(
      ([config, shop]) => {
        if (!active) return;
        setSavedConfig(config);
        setEnabled(config.enabled);
        setPoints(String(config.pointsPerMessage));
        setItems(shop.items);
        setShopEnabled(shop.enabled);
      },
      () => {
        if (active) setLoadFailed(true);
      },
    );
    return () => { active = false; };
  }, [loadAttempt]);

  const pointAmount = Number(points);
  const validPoints = points.trim() !== "" && Number.isSafeInteger(pointAmount) && pointAmount >= 0;
  const configDirty = savedConfig !== null && (enabled !== savedConfig.enabled || points !== String(savedConfig.pointsPerMessage));
  const saveConfig = async (): Promise<boolean> => {
    if (busy || !validPoints) return false;
    setBusy("config");
    const next = { enabled, pointsPerMessage: pointAmount };
    try {
      const ok = await loyaltyService.saveConfig(next);
      if (!ok) {
        toast.error(t("errors.saveFailed"));
        return false;
      }
      setSavedConfig(next);
      setPoints(String(pointAmount));
      toast.success(t("common.saved"));
      return true;
    } finally {
      setBusy(null);
    }
  };

  useRegisterDirty("settings.loyalty", configDirty, {
    onSave: saveConfig,
    onReset: () => {
      if (!savedConfig) return;
      setEnabled(savedConfig.enabled);
      setPoints(String(savedConfig.pointsPerMessage));
    },
  });

  if (loadFailed) {
    return (
      <Alert variant="destructive" onRetry={() => {
        setLoadFailed(false);
        setLoadAttempt((attempt) => attempt + 1);
      }}>
        {t("errors.loadFailed")}
      </Alert>
    );
  }
  if (!savedConfig) return <p role="status" className="text-caption text-muted-foreground">{t("common.loading")}</p>;

  const rewardCode = code.trim().replace(/^!+/, "").toLowerCase();
  const duplicateCode = rewardCode !== "" && items.some((item) => item.code === rewardCode);
  const rewardCost = Number(cost);
  const canAdd = rewardCode !== "" && !/\s/.test(rewardCode) && !duplicateCode && title.trim() !== ""
    && Number.isSafeInteger(rewardCost) && rewardCost > 0;

  const persistRewards = async (next: LoyaltyShopItem[]): Promise<boolean> => {
    if (busy) return false;
    setBusy("shop");
    try {
      const ok = await loyaltyService.saveShopItems(next);
      if (!ok) return false;
      setItems(next);
      toast.success(t("common.saved"));
      return true;
    } finally {
      setBusy(null);
    }
  };

  const toggleShop = async (checked: boolean): Promise<void> => {
    if (busy) return;
    setBusy("shop");
    try {
      if (await loyaltyService.saveShopEnabled(checked)) {
        setShopEnabled(checked);
        toast.success(t("common.saved"));
      } else {
        toast.error(t("errors.saveFailed"));
      }
    } finally {
      setBusy(null);
    }
  };

  const addReward = async (event: React.FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (!canAdd || busy) return;
    const item: LoyaltyShopItem = { id: crypto.randomUUID(), code: rewardCode, title: title.trim(), cost: rewardCost, enabled: true };
    if (soundId !== "") item.soundId = soundId;
    if (await persistRewards([...items, item])) {
      setCode("");
      setTitle("");
      setCost("");
      setSoundId("");
    } else {
      toast.error(t("errors.saveFailed"));
    }
  };

  return (
    <div className="space-y-3">
      <form
        className="space-y-3 rounded-2xl border border-border bg-field px-3.5 py-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (configDirty) void saveConfig();
        }}
      >
        <div className="flex items-center justify-between gap-3">
          <div>
            <FieldLabel htmlFor="settings-loyalty-earning" className="cursor-pointer font-semibold">
              {t("settings.loyalty.earning")}
            </FieldLabel>
            <FieldHint id="settings-loyalty-earning-hint">{t("settings.loyalty.earningHint")}</FieldHint>
          </div>
          <Switch
            id="settings-loyalty-earning"
            aria-describedby="settings-loyalty-earning-hint"
            checked={enabled}
            disabled={busy !== null}
            onCheckedChange={setEnabled}
          />
        </div>
        <div className="flex flex-wrap items-end justify-between gap-3">
          <Field>
            <FieldLabel htmlFor="settings-loyalty-points">{t("community.loyalty.pointsPerMessage")}</FieldLabel>
            <Input
              id="settings-loyalty-points"
              type="number"
              min={0}
              step={1}
              required
              value={points}
              disabled={busy !== null}
              onChange={(event) => setPoints(event.target.value)}
            />
          </Field>
          <Button type="submit" size="sm" busy={busy === "config"} disabled={busy !== null || !configDirty || !validPoints}>
            {t("common.save")}
          </Button>
        </div>
      </form>

      <section aria-labelledby="settings-loyalty-shop" className="space-y-3 rounded-2xl border border-border bg-field px-3.5 py-3">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h3 id="settings-loyalty-shop" className="text-sm font-semibold">{t("community.loyalty.shop.title")}</h3>
            <FieldHint>{t("community.loyalty.shop.hint")}</FieldHint>
          </div>
          <Switch
            checked={shopEnabled}
            disabled={busy !== null}
            aria-label={t("settings.loyalty.shopEnabled")}
            onCheckedChange={(checked) => void toggleShop(checked)}
          />
        </div>
        {items.length === 0 ? (
          <p className="rounded-xl border border-dashed border-border px-3 py-2.5 text-caption text-muted-foreground">
            {t("community.loyalty.shop.empty")}
          </p>
        ) : (
          <ul className="space-y-2">
            {items.map((item) => (
              <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-card px-3 py-2">
                <div className="min-w-0 flex-[1_1_12rem]">
                  <p id={`settings-loyalty-reward-${item.id}`} className="break-words text-sm font-semibold">{item.title}</p>
                  <div className="flex flex-wrap items-baseline gap-x-2 text-caption text-muted-foreground">
                    <code className="break-ids">!redeem {item.code}</code>
                    <span>{t("settings.loyalty.points", { count: formatNumber(item.cost, lang) })}</span>
                    {item.soundId ? <span>{sounds.find((sound) => sound.id === item.soundId)?.name ?? t("settings.loyalty.soundMissing")}</span> : null}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <Switch
                    checked={item.enabled}
                    disabled={busy !== null}
                    aria-label={item.title}
                    onCheckedChange={async (checked) => {
                      const ok = await persistRewards(items.map((reward) => reward.id === item.id ? { ...reward, enabled: checked } : reward));
                      if (!ok) toast.error(t("errors.saveFailed"));
                    }}
                  />
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    className="text-destructive-text"
                    disabled={busy !== null}
                    aria-label={t("common.delete")}
                    aria-describedby={`settings-loyalty-reward-${item.id}`}
                    onClick={() => setDeleteTarget(item)}
                  >
                    <Trash2 aria-hidden="true" className="size-4" />
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
        <form onSubmit={(event) => void addReward(event)} className="space-y-3 border-t border-border pt-3">
          <div className="grid gap-3 sm:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)_minmax(0,0.65fr)]">
            <Field>
              <FieldLabel htmlFor="settings-loyalty-title">{t("community.loyalty.shop.itemTitle")}</FieldLabel>
              <Input id="settings-loyalty-title" value={title} required disabled={busy !== null} onChange={(event) => setTitle(event.target.value)} />
            </Field>
            <Field>
              <FieldLabel htmlFor="settings-loyalty-code">{t("community.loyalty.shop.code")}</FieldLabel>
              <Input
                id="settings-loyalty-code"
                value={code}
                required
                disabled={busy !== null}
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                aria-invalid={duplicateCode || undefined}
                aria-describedby="settings-loyalty-code-hint"
                onChange={(event) => setCode(event.target.value)}
              />
              {duplicateCode ? (
                <FieldError id="settings-loyalty-code-hint">{t("settings.loyalty.duplicateCode")}</FieldError>
              ) : (
                <FieldHint id="settings-loyalty-code-hint">{t("settings.loyalty.codeHint")}</FieldHint>
              )}
            </Field>
            <Field>
              <FieldLabel htmlFor="settings-loyalty-cost">{t("community.loyalty.shop.cost")}</FieldLabel>
              <Input id="settings-loyalty-cost" type="number" min={1} step={1} value={cost} required disabled={busy !== null} onChange={(event) => setCost(event.target.value)} />
            </Field>
          </div>
          <Field>
            <FieldLabel htmlFor="settings-loyalty-sound">{t("settings.loyalty.sound")}</FieldLabel>
            <select
              id="settings-loyalty-sound"
              className={SELECT_CLASS}
              value={soundId}
              disabled={busy !== null}
              onChange={(event) => setSoundId(event.target.value)}
            >
              <option value="">{t("settings.loyalty.noSound")}</option>
              {sounds.filter((sound) => sound.enabled).map((sound) => <option key={sound.id} value={sound.id}>{sound.name}</option>)}
            </select>
          </Field>
          <Button type="submit" size="sm" disabled={busy !== null || !canAdd}>
            <Plus aria-hidden="true" className="size-4" />
            {t("common.add")}
          </Button>
        </form>
      </section>

      <ConfirmDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => { if (!open) setDeleteTarget(null); }}
        title={t("community.loyalty.shop.deleteConfirm", { title: deleteTarget?.title ?? "" })}
        description={t("common.deleteConfirmBody")}
        confirmLabel={t("common.delete")}
        cancelLabel={t("common.cancel")}
        variant="destructive"
        busy={busy !== null}
        onError={() => toast.error(t("errors.saveFailed"))}
        onConfirm={async () => {
          if (deleteTarget && !await persistRewards(items.filter((item) => item.id !== deleteTarget.id))) {
            throw new Error(t("errors.saveFailed"));
          }
        }}
      />
    </div>
  );
}
