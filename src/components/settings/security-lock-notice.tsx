/**
 * Hinweis „App ist gesperrt“ und, solange die App-Sicherheit aus ist und der Klartext-Modus nicht bestätigt wurde,
 * der Hinweis auf unverschlüsselte Zugangsdaten (Audit 04): Solange die App-Sicherheit aktiv, aber nicht entsperrt ist,
 * lassen sich keine Zugangsdaten speichern (Token-Import, OBS-Passwort …). Der Hinweis sagt
 * das vorher und führt zum Entsperren, statt erst beim Speichern mit einem Fehler zu enden.
 * Der Zustand kommt live aus `security_status` (nie angenommen); ohne Antwort bleibt der Hinweis weg.
 */

import * as React from "react";
import { Alert } from "@/components/ui/alert";
import { AppLink } from "@/components/ui/app-link";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/i18n";
import { settingsRepo } from "@/services/database/repositories/settings";
import { securityService } from "@/services/security";

const POLL_MS = 3_000;

export function SecurityLockNotice(): React.JSX.Element | null {
  const { t } = useI18n();
  const [locked, setLocked] = React.useState(false);
  const [vaultOff, setVaultOff] = React.useState(false);
  // Erst nach dem Lesen der Einstellung zeigen: Eine unbekannte Antwort gilt nicht als „nicht bestätigt“.
  const [unacknowledged, setUnacknowledged] = React.useState(false);

  React.useEffect(() => {
    let alive = true;
    settingsRepo
      .getAll()
      .then((all) => {
        if (alive) setUnacknowledged(all["security.plaintextAcknowledged"] !== true);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  React.useEffect(() => {
    let alive = true;
    const read = (): void => {
      securityService
        .status()
        .then((status) => {
          if (!alive) return;
          setLocked(status.enabled && status.locked);
          setVaultOff(!status.enabled);
        })
        .catch(() => {
          if (!alive) return;
          setLocked(false);
          setVaultOff(false);
        });
    };
    read();
    const timer = setInterval(read, POLL_MS);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, []);

  const acknowledge = (): void => {
    void settingsRepo.set("security.plaintextAcknowledged", true).then(() => setUnacknowledged(false)).catch(() => undefined);
  };

  if (!locked && vaultOff && unacknowledged) {
    return (
      <Alert variant="warning" data-testid="security-plaintext-notice">
        <p>{t("settings.security.plaintextNotice")}</p>
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <AppLink
            to="/settings/security"
            className="font-medium text-foreground underline underline-offset-2 hover:text-primary"
          >
            {t("settings.security.plaintextNoticeLink")}
          </AppLink>
          <Button type="button" size="sm" variant="outline" onClick={acknowledge}>
            {t("settings.security.plaintextNoticeAck")}
          </Button>
        </div>
      </Alert>
    );
  }
  if (!locked) return null;
  return (
    <Alert variant="warning" data-testid="security-lock-notice">
      {t("settings.security.lockNotice")}{" "}
      <AppLink
        to="/settings/security"
        className="font-medium text-foreground underline underline-offset-2 hover:text-primary"
      >
        {t("settings.security.lockNoticeLink")}
      </AppLink>
    </Alert>
  );
}
