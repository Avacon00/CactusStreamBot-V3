/**
 * Entsperren direkt im Einrichtungsassistenten. Nach jedem App-Start ist der Tresor
 * gesperrt; ohne dieses Feld ließe sich im Assistenten nichts speichern, und die
 * Einstellungen sind während der Ersteinrichtung nicht erreichbar.
 */

import * as React from "react";
import { Alert } from "@/components/ui/alert";
import { FieldHint } from "@/components/ui/field";
import { VaultUnlockForm } from "@/components/settings/vault-unlock-form";
import { useI18n } from "@/i18n";
import { securityService } from "@/services/security";

const POLL_MS = 3_000;

export function WizardUnlock({ onUnlocked }: { onUnlocked: () => void }): React.JSX.Element | null {
  const { t } = useI18n();
  const [locked, setLocked] = React.useState(false);

  React.useEffect(() => {
    let alive = true;
    const read = (): void => {
      securityService
        .status()
        .then((status) => {
          if (alive) setLocked(status.enabled && status.locked);
        })
        .catch(() => {
          if (alive) setLocked(false);
        });
    };
    read();
    const timer = setInterval(read, POLL_MS);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, []);

  if (!locked) return null;
  return (
    <Alert variant="warning">
      <div className="space-y-2">
        <p className="font-semibold">{t("settings.security.lockedTitle")}</p>
        <FieldHint>{t("wizard.security.unlockHint")}</FieldHint>
        <VaultUnlockForm
          inputId="wiz-unlock-password"
          onUnlocked={() => {
            setLocked(false);
            onUnlocked();
          }}
        />
      </div>
    </Alert>
  );
}
