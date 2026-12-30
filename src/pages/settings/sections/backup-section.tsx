/**
 * Backup-Section (§10/§20): erstellen, prüfen, wiederherstellen.
 * - Secrets nur MIT Backup-Passwort (neu abgeleitet) exportierbar.
 * - Verify zeigt SHA-256-Integrität ehrlich (ok/Fehlerliste).
 * - Restore braucht Preserve/Replace-Politik und liefert den RestoreReport
 *   (restored/skipped/failed) — kein stilles Leeren, keine Scheinerfolge.
 */

import * as React from "react";
import { Download, FolderOpen, Lock } from "lucide-react";
import { formatDateTime, formatNumber } from "@cactus/core";
import type { BackupInfo, BackupPolicy, BackupVerifyResult, RestoreReport } from "@cactus/contracts";
import type { SettingsValue } from "@cactus/contracts";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Field, FieldHint, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "@/components/ui/toast";
import { useI18n } from "@/i18n";
import { backupService } from "@/services/backup";
import { errorHasMarker } from "@/services/ipc";
import { settingsRepo } from "@/services/database/repositories/settings";
import { useUiStore } from "@/stores/useUiStore";
import { restoreEntryText } from "@/lib/restore-entry";
import { SettingSwitchRow } from "./setting-switch-row";

/** Mindestlänge des Backup-Passworts (Rust prüft dasselbe: `BACKUP_MIN_PASSWORD_LEN`). */
const BACKUP_MIN_PASSWORD_LENGTH = 12;

type VerifyEntry = Omit<BackupVerifyResult, "origin"> & {
  origin?: BackupVerifyResult["origin"];
};

function maskStreamerPath(entry: string): string {
  return entry
    .replace(/^media:\s+.+?(\s+—\s+)/, "media: ••••$1")
    .replace(/(?:[A-Za-z]:\\|\/)[^\s:—)]+/g, "••••");
}

function formatBytes(bytes: number, lang: "de" | "en"): string {
  if (bytes >= 1024 * 1024) return `${formatNumber(Math.round(bytes / (1024 * 1024)), lang)} MB`;
  if (bytes >= 1024) return `${formatNumber(Math.round(bytes / 1024), lang)} KB`;
  return `${formatNumber(bytes, lang)} B`;
}

export function BackupSection(): React.JSX.Element {
  const { t, lang } = useI18n();
  const streamerMode = useUiStore((s) => s.streamerMode);

  const [backups, setBackups] = React.useState<BackupInfo[] | null>(null);
  const [loadError, setLoadError] = React.useState<string | null>(null);
  const [backupDir, setBackupDir] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState<string | null>(null);

  // Erstellen: manuelle Sicherung ohne Secrets, verschlüsseltes Vollbackup mit Passwort.
  const [createPassword, setCreatePassword] = React.useState("");
  const passwordLongEnough = Array.from(createPassword).length >= BACKUP_MIN_PASSWORD_LENGTH;

  // Verify-Ergebnisse je Pfad
  const [verifyResults, setVerifyResults] = React.useState<Record<string, VerifyEntry>>({});

  // Restore-Dialog
  const [restoreTarget, setRestoreTarget] = React.useState<BackupInfo | null>(null);
  const [policy, setPolicy] = React.useState<BackupPolicy>("preserve");
  const [restorePassword, setRestorePassword] = React.useState("");
  const [withoutSecrets, setWithoutSecrets] = React.useState(false);
  const [restoreReport, setRestoreReport] = React.useState<RestoreReport | null>(null);

  const refresh = React.useCallback(async () => {
    try {
      const [list, all] = await Promise.all([
        backupService.list(),
        settingsRepo.getAll() as Promise<Record<string, SettingsValue>>,
      ]);
      setBackups(list);
      setBackupDir(typeof all["backup.dir"] === "string" ? (all["backup.dir"] as string) : null);
      setLoadError(null);
    } catch (err) {
      // §06: Lesefehler nie als „keine Backups" tarnen.
      setLoadError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  React.useEffect(() => {
    void refresh();
  }, [refresh]);

  const exporting = React.useRef(false);
  const createBackup = async (includeSecrets: boolean): Promise<void> => {
    if (busy || exporting.current) return;
    exporting.current = true;
    setBusy(includeSecrets ? "create-secrets" : "create");
    try {
      const info = await backupService.create({
        includeSecrets,
        password: includeSecrets ? createPassword : undefined,
      });
      setCreatePassword("");
      toast.success(t("settings.backup.create.created", { path: streamerMode ? "••••" : info.path }));
      await refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("errors.saveFailed"));
    } finally {
      exporting.current = false;
      setBusy(null);
    }
  };

  const verify = async (path: string): Promise<void> => {
    setBusy(`verify:${path}`);
    try {
      const result = await backupService.verify(path);
      setVerifyResults((prev) => ({ ...prev, [path]: result }));
    } catch (err) {
      // Fehler beim Verify selbst: Herkunft bleibt unbekannt (kein "absent"
      // behaupten, wenn die Prüfung selbst gescheitert ist, Befund 13.11.).
      setVerifyResults((prev) => ({
        ...prev,
        [path]: { ok: false, sha256: "", errors: [err instanceof Error ? err.message : String(err)] },
      }));
    } finally {
      setBusy(null);
    }
  };

  const closeRestore = (): void => {
    setRestoreTarget(null);
    setRestorePassword("");
    setWithoutSecrets(false);
  };

  const runRestore = async (): Promise<void> => {
    if (!restoreTarget) return;
    setBusy("restore");
    try {
      const report = await backupService.restore(restoreTarget.path, {
        policy,
        password: restoreTarget.includeSecrets && !withoutSecrets ? restorePassword : undefined,
      });
      setRestoreReport(report);
      closeRestore();
    } catch (err) {
      // Abbruch vor dem ersten Schreiben: Der Dialog bleibt für einen neuen Versuch offen.
      if (errorHasMarker(err, "backup-wrong-password")) toast.error(t("settings.backup.restore.wrongPassword"));
      else if (errorHasMarker(err, "backup-vault-locked")) toast.error(t("settings.backup.restore.vaultLocked"));
      else toast.error(err instanceof Error ? err.message : t("errors.generic"));
    } finally {
      setBusy(null);
    }
  };

  const openDir = async (): Promise<void> => {
    setBusy("dir");
    try {
      await backupService.openDir();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("errors.generic"));
    } finally {
      setBusy(null);
    }
  };

  const box = "space-y-3 rounded-2xl border border-border bg-field p-3.5";

  return (
    <div className="space-y-4">
      <h2 className="text-card-title">{t("settings.sections.backup")}</h2>

      {loadError ? (
        <Alert variant="destructive" onRetry={() => void refresh()} retryLabel={t("common.retry")}>
          {t("errors.loadFailed")}: <span className="break-ids">{loadError}</span>
        </Alert>
      ) : null}

      {restoreReport ? (
        <Alert variant={restoreReport.failed.length > 0 || restoreReport.skipped.length > 0 ? "warning" : "success"}>
          {t("settings.backup.restore.report", {
            restored: String(restoreReport.restored.length),
            skipped: String(restoreReport.skipped.length),
            failed: String(restoreReport.failed.length),
          })}
          {/* Herkunft ehrlich ausweisen (Befund 13.11.): ein Altbackup ohne
              Signatur ist importierbar, aber die Herkunft ist UNGEPRÜFT. */}
          {restoreReport.origin === "absent" ? (
            <p className="mt-2 text-caption">{t("settings.backup.restore.originAbsent")}</p>
          ) : null}
          {restoreReport.origin === "legacy" ? (
            <p className="mt-2 text-caption">{t("settings.backup.restore.originLegacy")}</p>
          ) : null}
          {restoreReport.origin === "verified" ? (
            <p className="mt-2 text-caption">{t("settings.backup.restore.originVerified")}</p>
          ) : null}
          {(["restored", "skipped", "failed"] as const).map((status) =>
            restoreReport[status].length === 0 ? null : (
              <div key={status} className="mt-2">
                <p className="font-medium">{t(`settings.backup.restore.${status}`)}</p>
                <ul className="list-disc pl-4 text-caption">
                  {restoreReport[status].map((entry, index) => (
                    <li key={`${index}-${entry}`} className="break-ids">
                      {streamerMode ? maskStreamerPath(restoreEntryText(t, entry)) : restoreEntryText(t, entry)}
                    </li>
                  ))}
                </ul>
              </div>
            ),
          )}
          {restoreReport.restored.length > 0 && (
            <Button className="mt-3" size="sm" variant="outline" onClick={() => window.location.reload()}>
              {t("settings.backup.restore.reload")}
            </Button>
          )}
        </Alert>
      ) : null}

      {/* Reihenfolge wie im Prototyp: manuelle Sicherung, verschlüsseltes Vollbackup, vorhandene Sicherungen. */}
      <div className={box}>
        <div>
          <p className="text-sm font-semibold">{t("settings.backup.manual.title")}</p>
          <FieldHint>{t("settings.backup.manual.hint")}</FieldHint>
          {backupDir ? (
            <FieldHint>
              {t("settings.backup.dir")}: <code className="text-tech break-ids">{streamerMode ? "••••" : backupDir}</code>
            </FieldHint>
          ) : null}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" busy={busy === "create"} disabled={busy !== null} onClick={() => void createBackup(false)}>
            <Download aria-hidden="true" className="size-4" />
            {t("settings.backup.manual.run")}
          </Button>
          <Button variant="outline" size="sm" disabled={busy !== null} busy={busy === "dir"} onClick={() => void openDir()}>
            <FolderOpen aria-hidden="true" className="size-4" />
            {t("settings.backup.openDir")}
          </Button>
        </div>
      </div>

      <SettingSwitchRow
        settingKey="backup.autoWeekly"
        id="backup-auto-weekly"
        label={t("settings.backup.auto.title")}
        hint={t("settings.backup.auto.hint")}
      />

      <div className={box}>
        <div>
          <p className="text-sm font-semibold">{t("settings.backup.encrypted.title")}</p>
          <FieldHint>{t("settings.backup.create.includeSecretsHint")}</FieldHint>
        </div>
        <Field className="max-w-xs">
          <FieldLabel htmlFor="backup-password">{t("settings.backup.create.password")}</FieldLabel>
          <Input id="backup-password" type="password" autoComplete="new-password" aria-describedby="backup-password-hint" value={createPassword} onChange={(e) => setCreatePassword(e.target.value)} />
          <FieldHint id="backup-password-hint" className={createPassword && !passwordLongEnough ? "text-destructive-text" : undefined}>
            {t("settings.backup.create.passwordMin", { min: String(BACKUP_MIN_PASSWORD_LENGTH) })}
          </FieldHint>
        </Field>
        <div>
          <Button variant="outline" size="sm" busy={busy === "create-secrets"} disabled={busy !== null || !passwordLongEnough} onClick={() => void createBackup(true)}>
            <Lock aria-hidden="true" className="size-4" />
            {t("settings.backup.encrypted.run")}
          </Button>
        </div>
      </div>

      <div className={box}>
        <p className="text-sm font-semibold">
          {t("settings.backup.list.title")}{backups ? ` (${backups.length})` : ""}
        </p>
        <div>
          {backups === null && !loadError ? (
            <p className="text-caption text-muted-foreground">{t("common.loading")}</p>
          ) : backups && backups.length === 0 ? (
            <EmptyState compact title={t("settings.backup.list.empty")} />
          ) : (
            <ul className="divide-y divide-border rounded-2xl border border-border bg-card">
              {(backups ?? []).map((b) => {
                const v = verifyResults[b.path];
                return (
                  <li key={b.path} className="space-y-2 px-3 py-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="min-w-0">
                        <p className="text-label truncate" title={streamerMode ? undefined : b.path}>
                          {streamerMode ? "••••" : b.path.split(/[/\\]/).pop()}
                        </p>
                        <p className="text-meta text-muted-foreground">
                          {t("settings.backup.list.createdAt")}: {formatDateTime(Date.parse(b.createdAt), lang)} ·{" "}
                          {t("settings.backup.list.size")}: {formatBytes(b.sizeBytes, lang)} · v{b.version}
                          {b.includeSecrets ? " · 🔒" : ""}
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        {v ? (
                          v.ok ? (
                            <Badge variant="success">{t("settings.backup.list.verified")}</Badge>
                          ) : (
                            <Badge variant="danger">{t("settings.backup.list.verifyFailed")}</Badge>
                          )
                        ) : null}
                        {/* Herkunft-Badge (Befund 13.11.): nur nach Verify, ehrlich. */}
                        {v && v.origin === "absent" ? (
                          <Badge variant="warning">{t("settings.backup.list.originAbsent")}</Badge>
                        ) : null}
                        {v && v.origin === "legacy" ? (
                          <Badge variant="warning">{t("settings.backup.list.originLegacy")}</Badge>
                        ) : null}
                        {v && v.origin === "invalid" ? (
                          <Badge variant="danger">{t("settings.backup.list.originInvalid")}</Badge>
                        ) : null}
                        {v && v.origin === "verified" ? (
                          <Badge variant="success">{t("settings.backup.list.originVerified")}</Badge>
                        ) : null}
                        <Button variant="outline" size="sm" disabled={busy !== null} busy={busy === `verify:${b.path}`} onClick={() => void verify(b.path)}>
                          {t("settings.backup.list.verify")}
                        </Button>
                        <Button variant="outline" size="sm" disabled={busy !== null} onClick={() => { setRestoreTarget(b); setRestoreReport(null); }}>
                          {t("settings.backup.list.restore")}
                        </Button>
                      </div>
                    </div>
                    {v && !v.ok && v.errors.length > 0 ? (
                      <ul className="list-disc pl-4 text-caption text-destructive-text">
                        {v.errors.map((e) => (
                          <li key={e} className="break-ids">{e}</li>
                        ))}
                      </ul>
                    ) : null}
                    {v ? (
                      <p className="text-meta text-muted-foreground">
                        {t("settings.backup.list.sha256")}: <code className="text-tech break-ids">{streamerMode ? "••••" : v.sha256}</code>
                      </p>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>

      <Dialog open={restoreTarget !== null} onOpenChange={(open) => { if (!open) closeRestore(); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("settings.backup.restore.title")}</DialogTitle>
            <DialogDescription>{t("settings.backup.restore.warning")}</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <Field>
              <FieldLabel htmlFor="restore-policy">{t("settings.backup.restore.policy")}</FieldLabel>
              <Select value={policy} onValueChange={(v) => setPolicy(v as BackupPolicy)}>
                <SelectTrigger id="restore-policy"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="preserve">{t("settings.backup.restore.policyPreserve")}</SelectItem>
                  <SelectItem value="replace">{t("settings.backup.restore.policyReplace")}</SelectItem>
                </SelectContent>
              </Select>
            </Field>
            {restoreTarget?.includeSecrets ? (
              <>
                <Field>
                  <FieldLabel htmlFor="restore-password">{t("settings.backup.create.password")}</FieldLabel>
                  <Input id="restore-password" type="password" autoComplete="off" disabled={withoutSecrets} value={restorePassword} onChange={(e) => setRestorePassword(e.target.value)} />
                </Field>
                <label htmlFor="restore-without-secrets" className="flex items-center gap-2 text-caption">
                  <Checkbox id="restore-without-secrets" checked={withoutSecrets} onCheckedChange={(value) => setWithoutSecrets(value === true)} />
                  {t("settings.backup.restore.withoutSecrets")}
                </label>
              </>
            ) : null}
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={closeRestore}>
              {t("common.cancel")}
            </Button>
            <Button
              variant="destructive"
              busy={busy === "restore"}
              disabled={Boolean(restoreTarget?.includeSecrets) && !withoutSecrets && !restorePassword}
              onClick={() => void runRestore()}
            >
              {t("settings.backup.restore.run")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
