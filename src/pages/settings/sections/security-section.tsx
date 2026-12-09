/**
 * Security-Section (§10): App-Passwort + registrierte Secrets + Legacy-Migration.
 * - Argon2id leitet den Schlüssel ab (KEIN Verschlüsselungsverfahren),
 *   AES-256-GCM schützt registrierte Secrets — aber NUR bei aktivierter
 *   App-Sicherheit. Ohne Aktivierung wird das ehrlich ausgewiesen.
 * - Secret-Werte werden nie angezeigt (nur Schlüssel + Zustand).
 * - Fehlversuche: wrong-password / rate-limited sind Produktzustände,
 *   keine stillen Abbrüche.
 */

import * as React from "react";
import { formatDateTime } from "@cactus/core";
import { Lock, ShieldCheck } from "lucide-react";
import { HISTORY_RETENTION_DAYS, SECRET_KEYS, isHistoryRetentionDays, type HistoryRetentionDays, type SecurityStatus } from "@cactus/contracts";
import { Alert } from "@/components/ui/alert";
import { Badge, StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, FieldHint, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { toast } from "@/components/ui/toast";
import { useI18n } from "@/i18n";
import { settingsRepo } from "@/services/database/repositories/settings";
import { securityService } from "@/services/security";

const MIN_PASSWORD_LENGTH = 8;

/** Service-Fehlercodes → i18n (Rest bleibt als ehrliche Rohmeldung). */
function securityErrorMessage(err: unknown, t: (key: string, vars?: Record<string, string>) => string): string {
  const raw = err instanceof Error ? err.message : String(err);
  if (raw.includes("wrong-password")) return t("settings.security.wrongPassword");
  if (raw.includes("rate-limited")) return t("settings.security.tooManyAttempts");
  return raw;
}

export function SecuritySection(): React.JSX.Element {
  const { t, lang } = useI18n();
  const [status, setStatus] = React.useState<SecurityStatus | null>(null);
  const [loadError, setLoadError] = React.useState<string | null>(null);
  const [storedKeys, setStoredKeys] = React.useState<Set<string>>(new Set());

  // Formulare
  const [enablePw, setEnablePw] = React.useState("");
  const [enablePwRepeat, setEnablePwRepeat] = React.useState("");
  const [unlockPw, setUnlockPw] = React.useState("");
  const [disablePw, setDisablePw] = React.useState("");
  const [changeCurrent, setChangeCurrent] = React.useState("");
  const [changeNew, setChangeNew] = React.useState("");
  const [changeRepeat, setChangeRepeat] = React.useState("");
  const [busy, setBusy] = React.useState<string | null>(null);
  const [formError, setFormError] = React.useState<string | null>(null);

  // Legacy-Migration
  const [legacyFound, setLegacyFound] = React.useState<string[] | null>(null);
  const [legacyBusy, setLegacyBusy] = React.useState(false);

  // Aufbewahrung der Verlaufsdaten: "default" = bisherige feste Fristen (nichts wird verkürzt).
  const [retention, setRetention] = React.useState<HistoryRetentionDays | "default">("default");
  const [retentionBusy, setRetentionBusy] = React.useState(false);

  React.useEffect(() => {
    let cancelled = false;
    void Promise.resolve(settingsRepo.getAll())
      .then((all) => {
        const stored = all["privacy.historyRetentionDays"];
        if (!cancelled && isHistoryRetentionDays(stored)) setRetention(stored);
      })
      .catch(() => undefined); // Lesefehler: "Standard" bleibt stehen
    return () => {
      cancelled = true;
    };
  }, []);

  const pickRetention = async (next: HistoryRetentionDays | "default"): Promise<void> => {
    setRetentionBusy(true);
    try {
      await settingsRepo.set("privacy.historyRetentionDays", next === "default" ? null : next);
      setRetention(next);
      toast.success(t("settings.saved"));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("errors.saveFailed"));
    } finally {
      setRetentionBusy(false);
    }
  };

  const refresh = React.useCallback(async () => {
    try {
      const [s, keys] = await Promise.all([securityService.status(), securityService.listStoredKeys()]);
      setStatus(s);
      setStoredKeys(new Set(keys));
      setLoadError(null);
    } catch (err) {
      // §06: Lesefehler zeigen, nie als „deaktiviert" tarnen.
      setLoadError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  React.useEffect(() => {
    void refresh();
  }, [refresh]);

  const run = async (action: string, fn: () => Promise<void>): Promise<void> => {
    setBusy(action);
    setFormError(null);
    try {
      await fn();
      await refresh();
    } catch (err) {
      setFormError(securityErrorMessage(err, t));
    } finally {
      setBusy(null);
    }
  };

  if (loadError && !status) {
    return (
      <Alert variant="destructive" onRetry={() => void refresh()} retryLabel={t("common.retry")}>
        {t("errors.loadFailed")}: <span className="break-ids">{loadError}</span>
      </Alert>
    );
  }
  if (!status) {
    return <p className="text-caption text-muted-foreground">{t("common.loading")}</p>;
  }

  const mismatch = (a: string, b: string): boolean => a.length > 0 && a !== b;
  const tooShort = (pw: string): boolean => pw.length > 0 && pw.trim().length < MIN_PASSWORD_LENGTH;

  const box = "space-y-3 rounded-xl border border-border bg-field p-3.5";
  // Reihen mit Elementen NEBENEINANDER dürfen keinen vertikalen Abstand (space-y) erben, sonst rutscht ihr Inhalt nach unten.
  const row = "rounded-xl border border-border bg-field p-3";
  const statusLabel = !status.enabled
    ? t("settings.security.statusDisabled")
    : status.locked
      ? t("settings.security.statusLocked")
      : t("settings.security.statusEnabled");

  return (
    <div className="space-y-4">
      <h2 className="text-card-title">{t("settings.security.title")}</h2>
      <p className="text-caption text-muted-foreground">{t("settings.security.intro")}</p>

      {formError ? <Alert variant="destructive">{formError}</Alert> : null}
      {loadError ? <Alert variant="warning"><span className="break-ids">{loadError}</span></Alert> : null}

      {/* Status: Kachel, Titel, Pille — wie die Zeilen der anderen Abschnitte. */}
      <div className={`${row} flex flex-wrap items-center gap-2.5`}>
        <span className={`tint-${status.enabled && !status.locked ? "mint" : "gelb"} inline-flex size-9 shrink-0 items-center justify-center rounded-lg bg-[var(--tint-f)] text-[var(--tint-i)]`}>
          {status.locked ? <Lock aria-hidden="true" className="size-4" /> : <ShieldCheck aria-hidden="true" className="size-4" />}
        </span>
        <div className="min-w-0 flex-[1_1_16rem]">
          <p className="font-semibold leading-tight">{t("settings.security.title")}</p>
          {status.enabled && !status.locked && status.createdAt ? (
            <p className="text-caption text-muted-foreground">
              {`${t("common.createdAt")}: ${formatDateTime(Date.parse(status.createdAt), lang)}`}
            </p>
          ) : null}
        </div>
        {status.enabled && status.locked ? (
          // Gesperrt ist ein stabiler Zustand, kein Ladevorgang: Schloss statt Lade-Symbol.
          <Badge variant="warning" className="gap-1.5">
            <Lock aria-hidden="true" className="size-3.5" />
            {statusLabel}
          </Badge>
        ) : (
          <StatusBadge status={!status.enabled ? "warning" : "success"} label={statusLabel} />
        )}
      </div>

      {!status.enabled ? (
        <div className={box}>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field>
              <FieldLabel htmlFor="sec-enable-pw">{t("settings.security.newPassword")}</FieldLabel>
              <Input id="sec-enable-pw" type="password" autoComplete="new-password" value={enablePw} onChange={(e) => setEnablePw(e.target.value)} />
              {tooShort(enablePw) ? <FieldHint className="text-destructive-text">{t("wizard.security.passwordTooShort", { min: String(MIN_PASSWORD_LENGTH) })}</FieldHint> : null}
            </Field>
            <Field>
              <FieldLabel htmlFor="sec-enable-pw2">{t("settings.security.repeatPassword")}</FieldLabel>
              <Input id="sec-enable-pw2" type="password" autoComplete="new-password" value={enablePwRepeat} onChange={(e) => setEnablePwRepeat(e.target.value)} />
              {mismatch(enablePw, enablePwRepeat) ? <FieldHint className="text-destructive-text">{t("wizard.security.passwordMismatch")}</FieldHint> : null}
            </Field>
          </div>
          <Button
            size="sm"
            busy={busy === "enable"}
            disabled={!enablePw || tooShort(enablePw) || enablePw !== enablePwRepeat}
            onClick={() =>
              void run("enable", async () => {
                await securityService.enable(enablePw);
                setEnablePw("");
                setEnablePwRepeat("");
                toast.success(t("wizard.security.enabledSuccess"));
              })
            }
          >
            {t("settings.security.enable")}
          </Button>
        </div>
      ) : null}

      {status.enabled && status.locked ? (
        // Entsperren: eigene, deutlich sichtbare Karte; Enter schickt das Formular ab.
        <form
          className="tint-gelb space-y-3 rounded-2xl border border-border bg-[var(--tint-f)] p-3.5"
          onSubmit={(event) => {
            event.preventDefault();
            if (!unlockPw || busy === "unlock") return;
            void run("unlock", async () => { await securityService.unlock(unlockPw); setUnlockPw(""); });
          }}
        >
          <div className="flex items-start gap-3">
            <Lock aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-[var(--tint-i)]" />
            <div>
              <p className="font-semibold">{t("settings.security.lockedTitle")}</p>
              <FieldHint>{t("settings.security.lockedHint")}</FieldHint>
            </div>
          </div>
          <div className="flex flex-wrap items-end gap-2">
            <Field className="min-w-56 flex-1">
              <FieldLabel htmlFor="sec-unlock-pw">{t("settings.security.password")}</FieldLabel>
              <Input id="sec-unlock-pw" type="password" autoComplete="current-password" autoFocus value={unlockPw} onChange={(e) => setUnlockPw(e.target.value)} />
            </Field>
            <Button type="submit" size="sm" busy={busy === "unlock"} disabled={!unlockPw}>
              {t("settings.security.unlock")}
            </Button>
          </div>
        </form>
      ) : null}

      {status.enabled && !status.locked ? (
        <>
          <div className={`${row} flex flex-wrap items-center justify-between gap-3`}>
            <FieldHint>{t("settings.security.lockHint")}</FieldHint>
            <Button variant="outline" size="sm" busy={busy === "lock"} onClick={() => void run("lock", async () => { await securityService.lock(); })}>
              {t("settings.security.lock")}
            </Button>
          </div>
          <div className={box}>
            <p className="text-sm font-semibold">{t("settings.security.changePassword")}</p>
            <div className="grid gap-3 sm:grid-cols-3">
              <Field>
                <FieldLabel htmlFor="sec-cur-pw">{t("settings.security.currentPassword")}</FieldLabel>
                <Input id="sec-cur-pw" type="password" autoComplete="current-password" value={changeCurrent} onChange={(e) => setChangeCurrent(e.target.value)} />
              </Field>
              <Field>
                <FieldLabel htmlFor="sec-new-pw">{t("settings.security.newPassword")}</FieldLabel>
                <Input id="sec-new-pw" type="password" autoComplete="new-password" value={changeNew} onChange={(e) => setChangeNew(e.target.value)} />
                {tooShort(changeNew) ? <FieldHint className="text-destructive-text">{t("wizard.security.passwordTooShort", { min: String(MIN_PASSWORD_LENGTH) })}</FieldHint> : null}
              </Field>
              <Field>
                <FieldLabel htmlFor="sec-new-pw2">{t("settings.security.repeatPassword")}</FieldLabel>
                <Input id="sec-new-pw2" type="password" autoComplete="new-password" value={changeRepeat} onChange={(e) => setChangeRepeat(e.target.value)} />
                {mismatch(changeNew, changeRepeat) ? <FieldHint className="text-destructive-text">{t("wizard.security.passwordMismatch")}</FieldHint> : null}
              </Field>
            </div>
            <Button
              variant="outline"
              size="sm"
              busy={busy === "change"}
              disabled={!changeCurrent || !changeNew || tooShort(changeNew) || changeNew !== changeRepeat}
              onClick={() =>
                void run("change", async () => {
                  await securityService.changePassword(changeCurrent, changeNew);
                  setChangeCurrent("");
                  setChangeNew("");
                  setChangeRepeat("");
                  toast.success(t("settings.saved"));
                })
              }
            >
              {t("settings.security.changePassword")}
            </Button>
          </div>
          <div className="space-y-2 rounded-2xl border border-destructive/40 bg-field p-3.5">
            <FieldHint>{t("settings.security.disable")}</FieldHint>
            <div className="flex flex-wrap items-end gap-2">
              <Field className="w-56">
                <FieldLabel htmlFor="sec-disable-pw">{t("settings.security.currentPassword")}</FieldLabel>
                <Input id="sec-disable-pw" type="password" autoComplete="current-password" value={disablePw} onChange={(e) => setDisablePw(e.target.value)} />
              </Field>
              <Button variant="destructive" size="sm" busy={busy === "disable"} disabled={!disablePw}
                onClick={() => void run("disable", async () => { await securityService.disable(disablePw); setDisablePw(""); })}>
                {t("settings.security.disable")}
              </Button>
            </div>
          </div>
        </>
      ) : null}

      {/* Datenschutz & Aufbewahrung (Prototyp): wählbare Frist für abgeschlossene Verlaufsdaten. */}
      <div className={box}>
        <div>
          <p className="text-sm font-semibold">{t("settings.security.retention.title")}</p>
          <FieldHint>{t("settings.security.retention.hint")}</FieldHint>
        </div>
        <SegmentedControl
          value={String(retention)}
          ariaLabel={t("settings.security.retention.title")}
          options={[
            { value: "default", label: t("settings.security.retention.default") },
            ...HISTORY_RETENTION_DAYS.map((days) => ({ value: String(days), label: t("settings.security.retention.days", { count: String(days) }) })),
          ]}
          onChange={(next) => {
            if (retentionBusy) return;
            const days = Number(next);
            if (next === "default") void pickRetention("default");
            else if (isHistoryRetentionDays(days)) void pickRetention(days);
          }}
        />
        <FieldHint>{t("settings.security.retention.note")}</FieldHint>
      </div>

      <div className={box}>
        <div>
          <p className="text-sm font-semibold">{t("settings.security.secrets.title")}</p>
          <FieldHint>{t("settings.security.secrets.body")}</FieldHint>
        </div>
        <ul className="divide-y divide-border rounded-2xl border border-border bg-card">
          {SECRET_KEYS.map((key) => (
            <li key={key} className="flex items-center justify-between gap-2 px-3 py-2">
              <code className="text-caption text-tech break-ids">{key}</code>
              {storedKeys.has(key) ? (
                <Badge variant="success">{t("settings.security.secrets.stored")}</Badge>
              ) : (
                <Badge variant="neutral">{t("settings.security.secrets.notSet")}</Badge>
              )}
            </li>
          ))}
        </ul>
      </div>

      <div className={box}>
        <div>
          <p className="text-sm font-semibold">{t("settings.security.legacyMigration.title")}</p>
          <FieldHint>{t("settings.security.legacyMigration.body")}</FieldHint>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            size="sm"
            busy={legacyBusy}
            onClick={() =>
              void run("legacy-check", async () => {
                setLegacyBusy(true);
                try {
                  const found = await securityService.checkLegacySecrets();
                  setLegacyFound(found);
                } finally {
                  setLegacyBusy(false);
                }
              })
            }
          >
            {t("settings.security.legacyMigration.run")}
          </Button>
          {legacyFound && legacyFound.length > 0 ? (
            <Button
              size="sm"
              busy={busy === "legacy-migrate"}
              onClick={() =>
                void run("legacy-migrate", async () => {
                  const migrated = await securityService.migrateLegacy();
                  setLegacyFound(null);
                  toast.success(t("settings.security.legacyMigration.done", { count: String(migrated) }));
                })
              }
            >
              {t("common.migrate")}
            </Button>
          ) : null}
        </div>
        {legacyFound && legacyFound.length > 0 ? (
          <Alert variant="warning">{t("settings.security.legacyMigration.found", { count: String(legacyFound.length) })}</Alert>
        ) : null}
        {legacyFound && legacyFound.length === 0 ? (
          <Alert variant="info">{t("settings.security.legacyMigration.none")}</Alert>
        ) : null}
      </div>
    </div>
  );
}
