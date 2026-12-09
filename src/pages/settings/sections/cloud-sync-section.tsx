/**
 * CloudSync-Section (§18): Bridge-Konfiguration für die Server-Edition (Stufe F).
 * - Boundary wird ehrlich ausgewiesen: ohne Server bleibt alles lokal.
 * - Base-Url-Ablehnungsgründe sind Produktzustände (embedded-credentials,
 *   has-query, has-fragment, insecure-not-loopback, invalid-url, not-local) — keine
 *   stillen Defaults. Unverschlüsselt NUR als ausgewiesene Loopback-Ausnahme.
 * - Relay: ok / empty / auth-error / network-error bleiben getrennt; ein leerer
 *   Poll ist keine Fehlermeldung. Stale-Ergebnisse werden über Generationen
 *   verworfen (URL-/Auth-Wechsel).
 * - Bridge-Token ist ein registriertes Secret (cloud.bridgeToken, §10).
 */

import * as React from "react";
import { CloudDownload, CloudUpload, RadioTower } from "lucide-react";
import { formatDateTime } from "@cactus/core";
import type { BaseUrlRejection, RelayPollResult, SettingsValue, SyncOperationState, SyncScope } from "@cactus/contracts";
import { SYNC_SCOPES } from "@cactus/contracts";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, FieldHint, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toast";
import { useI18n } from "@/i18n";
import { cloudSyncService, validateBaseUrl } from "@/services/cloud/sync";
import { settingsRepo } from "@/services/database/repositories/settings";
import { securityService } from "@/services/security";
import { useRegisterDirty } from "@/stores/useUnsavedStore";

export function CloudSyncSection(): React.JSX.Element {
  const { t, lang } = useI18n();

  const [baseUrl, setBaseUrl] = React.useState("");
  const [tenantId, setTenantId] = React.useState("");
  const [allowInsecureLoopback, setAllowInsecureLoopback] = React.useState(false);
  const [syncEnabled, setSyncEnabled] = React.useState(false);
  const [relayEnabled, setRelayEnabled] = React.useState(false);
  const [savedConfig, setSavedConfig] = React.useState({
    baseUrl: "",
    tenantId: "",
    allowInsecureLoopback: false,
    syncEnabled: false,
    relayEnabled: false,
  });
  const [tokenStored, setTokenStored] = React.useState(false);
  const [tokenInput, setTokenInput] = React.useState("");
  const [urlRejection, setUrlRejection] = React.useState<BaseUrlRejection | null>(null);
  const [busy, setBusy] = React.useState<string | null>(null);

  const [pushState, setPushState] = React.useState<SyncOperationState>({ kind: "idle" });
  const [pullState, setPullState] = React.useState<SyncOperationState>({ kind: "idle" });
  const [relayState, setRelayState] = React.useState<RelayPollResult | null>(null);
  const [lastSyncMs, setLastSyncMs] = React.useState<number | null>(null);

  React.useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const all: Record<string, SettingsValue> = await settingsRepo.getAll();
        if (cancelled) return;
        const nextUrl = typeof all["cloud.baseUrl"] === "string" ? (all["cloud.baseUrl"] as string) : "";
        const nextTenant = typeof all["cloud.tenantId"] === "string" ? (all["cloud.tenantId"] as string) : "";
        const nextInsecure = all["cloud.allowInsecureLoopback"] === true;
        const nextSync = all["cloud.syncEnabled"] === true;
        const nextRelay = all["cloud.relayEnabled"] === true;
        setBaseUrl(nextUrl);
        setTenantId(nextTenant);
        setAllowInsecureLoopback(nextInsecure);
        setSyncEnabled(nextSync);
        setRelayEnabled(nextRelay);
        setSavedConfig({
          baseUrl: nextUrl,
          tenantId: nextTenant,
          allowInsecureLoopback: nextInsecure,
          syncEnabled: nextSync,
          relayEnabled: nextRelay,
        });
        const keys = await securityService.listStoredKeys();
        if (!cancelled) setTokenStored(keys.includes("cloud.bridgeToken"));
        setLastSyncMs(cloudSyncService.getLastSyncMs());
      } catch {
        // Lesefehler: Felder bleiben leer, keine erfundenen Werte (§06).
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const saveConfig = async (): Promise<boolean> => {
    // Base-Url-Validierung VOR dem Speichern — Ablehnung ist ein Zustand.
    const rejection = baseUrl.trim() ? validateBaseUrl(baseUrl.trim(), { allowInsecureLoopback }) : null;
    setUrlRejection(rejection);
    if (rejection) return false;

    setBusy("save");
    try {
      const nextUrl = baseUrl.trim();
      const nextTenant = tenantId.trim();
      await settingsRepo.setMany([
        ["cloud.baseUrl", nextUrl],
        ["cloud.tenantId", nextTenant],
        ["cloud.scopes", SYNC_SCOPES as unknown as SettingsValue],
        ["cloud.allowInsecureLoopback", allowInsecureLoopback],
        ["cloud.syncEnabled", syncEnabled],
        ["cloud.relayEnabled", relayEnabled],
      ]);
      if (tokenInput.trim()) {
        await securityService.encryptSecret("cloud.bridgeToken", tokenInput.trim());
        setTokenInput("");
        setTokenStored(true);
      }
      setSavedConfig({
        baseUrl: nextUrl,
        tenantId: nextTenant,
        allowInsecureLoopback,
        syncEnabled,
        relayEnabled,
      });
      // §18: Konfig-Wechsel macht laufende Polls veraltet; die alte Anzeige
      // gehört zur alten Konfiguration und wird ehrlich zurückgesetzt.
      cloudSyncService.bumpRelayGeneration();
      setRelayState(null);
      toast.success(t("common.saved"));
      return true;
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("errors.saveFailed"));
      return false;
    } finally {
      setBusy(null);
    }
  };

  const cloudDirty =
    baseUrl.trim() !== savedConfig.baseUrl.trim() ||
    tenantId.trim() !== savedConfig.tenantId.trim() ||
    allowInsecureLoopback !== savedConfig.allowInsecureLoopback ||
    syncEnabled !== savedConfig.syncEnabled ||
    relayEnabled !== savedConfig.relayEnabled ||
    tokenInput.trim() !== "";

  useRegisterDirty("settings.cloudSync", cloudDirty, {
    onSave: saveConfig,
    onReset: () => {
      setBaseUrl(savedConfig.baseUrl);
      setTenantId(savedConfig.tenantId);
      setAllowInsecureLoopback(savedConfig.allowInsecureLoopback);
      setSyncEnabled(savedConfig.syncEnabled);
      setRelayEnabled(savedConfig.relayEnabled);
      setTokenInput("");
      setUrlRejection(null);
    },
  });

  const runPush = async (): Promise<void> => {
    setBusy("push");
    setPushState({ kind: "running" });
    try {
      const state = await cloudSyncService.push();
      setPushState(state);
      setLastSyncMs(cloudSyncService.getLastSyncMs());
    } catch (err) {
      setPushState({ kind: "error", message: err instanceof Error ? err.message : String(err), retryable: true, atMs: Date.now() });
    } finally {
      setBusy(null);
    }
  };

  const runPull = async (): Promise<void> => {
    setBusy("pull");
    setPullState({ kind: "running" });
    try {
      const state = await cloudSyncService.pull();
      setPullState(state);
      setLastSyncMs(cloudSyncService.getLastSyncMs());
    } catch (err) {
      setPullState({ kind: "error", message: err instanceof Error ? err.message : String(err), retryable: true, atMs: Date.now() });
    } finally {
      setBusy(null);
    }
  };

  const runRelayPoll = async (): Promise<void> => {
    setBusy("relay");
    try {
      const result = await cloudSyncService.pollRelay();
      // §18: Stale-Ergebnisse verwerfen — wenn inzwischen die Konfiguration
      // gespeichert oder ein neuerer Poll gestartet wurde, ist dieses
      // Ergebnis überholt und darf die Anzeige nicht überschreiben.
      if (result.generation === cloudSyncService.getRelayGeneration()) {
        setRelayState(result);
      }
    } catch (err) {
      setRelayState({
        kind: "network-error",
        message: err instanceof Error ? err.message : String(err),
        retryable: true,
        generation: cloudSyncService.getRelayGeneration(),
      });
    } finally {
      setBusy(null);
    }
  };

  const rejectionMessage = (r: BaseUrlRejection): string => {
    if (r === "insecure-not-loopback") return t("settings.cloudSync.baseUrlInsecureRejected");
    if (r === "not-local") return t("settings.cloudSync.baseUrlNotLocal");
    return t("settings.cloudSync.baseUrlInvalid");
  };

  const opStateBadge = (state: SyncOperationState): React.ReactNode => {
    switch (state.kind) {
      case "idle":
        return null;
      case "running":
        return <Badge variant="info">{t("common.loading")}</Badge>;
      case "ok":
        return <Badge variant="success">{t("settings.cloudSync.relay.ok")} · {formatDateTime(state.atMs, lang)}</Badge>;
      case "empty":
        return <Badge variant="neutral">{t("settings.cloudSync.relay.empty")}</Badge>;
      case "error":
        return (
          <Badge variant="danger">
            {state.message} · {state.retryable ? t("errors.retryable") : t("errors.notRetryable")}
          </Badge>
        );
    }
  };

  return (
    <div className="space-y-4">
      <h2 className="text-card-title">{t("settings.cloudSync.title")}</h2>
      <Alert variant="info">{t("settings.cloudSync.boundary")}</Alert>

      {/* Aufbau des Prototyps: erst die Schalter, dann Server-Zugang, dann Status mit Abgleich. */}
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-3 rounded-2xl border border-border bg-field p-3.5">
          <FieldLabel htmlFor="cloud-sync" className="cursor-pointer font-semibold">{t("settings.cloudSync.syncEnabled")}</FieldLabel>
          <Switch id="cloud-sync" checked={syncEnabled} onCheckedChange={setSyncEnabled} />
        </div>
        <div className="flex items-center justify-between gap-3 rounded-2xl border border-border bg-field p-3.5">
          <FieldLabel htmlFor="cloud-relay" className="cursor-pointer font-semibold">{t("settings.cloudSync.relayEnabled")}</FieldLabel>
          <Switch id="cloud-relay" checked={relayEnabled} onCheckedChange={setRelayEnabled} />
        </div>
      </div>

      <div className="space-y-4 rounded-2xl border border-border bg-field p-3.5">
        <Field>
          <FieldLabel htmlFor="cloud-baseurl">{t("settings.cloudSync.baseUrl")}</FieldLabel>
          <Input
            id="cloud-baseurl"
            value={baseUrl}
            onChange={(e) => { setBaseUrl(e.target.value); setUrlRejection(null); }}
            className="text-tech"
            placeholder="http://127.0.0.1:9700"
          />
          <FieldHint>{t("settings.cloudSync.baseUrlHint")}</FieldHint>
          {urlRejection ? <p className="text-caption text-destructive-text" role="alert">{rejectionMessage(urlRejection)}</p> : null}
        </Field>

        <div className="flex items-center justify-between gap-3 rounded-2xl border border-border bg-card p-3">
          <div>
            <FieldLabel htmlFor="cloud-insecure" className="cursor-pointer">{t("settings.cloudSync.allowInsecureLoopback")}</FieldLabel>
            <FieldHint>{t("settings.cloudSync.baseUrlInsecureRejected")}</FieldHint>
          </div>
          <Switch id="cloud-insecure" checked={allowInsecureLoopback} onCheckedChange={setAllowInsecureLoopback} />
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <Field>
            <FieldLabel htmlFor="cloud-tenant">{t("settings.cloudSync.tenant")}</FieldLabel>
            <Input id="cloud-tenant" value={tenantId} onChange={(e) => setTenantId(e.target.value)} className="text-tech" />
          </Field>
          <Field>
            <FieldLabel htmlFor="cloud-token">{t("settings.cloudSync.token")}</FieldLabel>
            <Input
              id="cloud-token"
              type="password"
              autoComplete="off"
              value={tokenInput}
              onChange={(e) => setTokenInput(e.target.value)}
              placeholder={tokenStored ? "••••••••" : ""}
            />
          </Field>
        </div>
        <FieldHint>
          {t("settings.cloudSync.tokenHint")}
          {" · "}
          {tokenStored ? t("settings.security.secrets.stored") : t("settings.security.secrets.notSet")}
        </FieldHint>
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-caption text-muted-foreground">{t("settings.cloudSync.scopes")}:</span>
          {SYNC_SCOPES.map((s: SyncScope) => (
            <Badge key={s} variant="outline">{s}</Badge>
          ))}
        </div>

        <Button size="sm" busy={busy === "save"} onClick={() => void saveConfig()}>
          {t("common.save")}
        </Button>
      </div>

      <div className="space-y-3 rounded-2xl border border-border bg-field p-3.5">
        <div>
          <p className="text-sm font-semibold">{t("settings.cloudSync.status")}</p>
          <FieldHint>
            {lastSyncMs !== null
              ? `${t("settings.cloudSync.lastSync")}: ${formatDateTime(lastSyncMs, lang)}`
              : `${t("settings.cloudSync.lastSync")}: ${t("common.never")}`}
          </FieldHint>
        </div>
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" size="sm" busy={busy === "push"} disabled={!syncEnabled} onClick={() => void runPush()}>
              <CloudUpload aria-hidden="true" className="size-4" />
              {t("settings.cloudSync.push")}
            </Button>
            {opStateBadge(pushState)}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" size="sm" busy={busy === "pull"} disabled={!syncEnabled} onClick={() => void runPull()}>
              <CloudDownload aria-hidden="true" className="size-4" />
              {t("settings.cloudSync.pull")}
            </Button>
            {opStateBadge(pullState)}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" size="sm" busy={busy === "relay"} disabled={!relayEnabled} onClick={() => void runRelayPoll()}>
              <RadioTower aria-hidden="true" className="size-4" />
              {t("settings.cloudSync.relay.title")}
            </Button>
            {relayState ? (
              relayState.kind === "ok" ? (
                <Badge variant="success">{t("settings.cloudSync.relay.ok")} ({relayState.actions.length})</Badge>
              ) : relayState.kind === "empty" ? (
                <Badge variant="neutral">{t("settings.cloudSync.relay.empty")}</Badge>
              ) : relayState.kind === "auth-error" ? (
                <Badge variant="danger">{t("settings.cloudSync.relay.authError")}: {relayState.message}</Badge>
              ) : (
                <Badge variant="danger">
                  {t("settings.cloudSync.relay.networkError")}: {relayState.message} ·{" "}
                  {relayState.retryable ? t("errors.retryable") : t("errors.notRetryable")}
                </Badge>
              )
            ) : null}
          </div>
          <FieldHint>{t("settings.cloudSync.relay.staleNote")}</FieldHint>
        </div>
      </div>
    </div>
  );
}
