/**
 * Entsperr-Dialog beim App-Start. Ist die App-Sicherheit aktiv, startet der Tresor gesperrt, und
 * Twitch & Co. verbinden sich erst nach dem Entsperren. Ohne diese Abfrage bliebe der Bot nach
 * einem (Auto-)Start still, bis man den Weg in die Einstellungen findet.
 * Fragt einmal pro Start; „Später“ schließt, der Hinweis in den Konto-Einstellungen bleibt.
 * Scheitert die Statusabfrage, wird sie ein paarmal wiederholt.
 */

import * as React from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { VaultUnlockForm } from "@/components/settings/vault-unlock-form";
import { useI18n } from "@/i18n";
import { securityService } from "@/services/security";

const RETRY_DELAYS_MS = [1_000, 3_000, 10_000];

export function VaultUnlockDialog({ enabled }: { enabled: boolean }): React.JSX.Element {
  const { t } = useI18n();
  const [open, setOpen] = React.useState(false);
  const asked = React.useRef(false);

  React.useEffect(() => {
    if (!enabled || asked.current) return;
    let alive = true;
    let timer: number | undefined;
    const ask = (attempt: number): void => {
      securityService
        .status()
        .then((status) => {
          if (!alive || asked.current) return;
          asked.current = true;
          if (status.enabled && status.locked) setOpen(true);
        })
        .catch(() => {
          const delay = RETRY_DELAYS_MS[attempt];
          if (alive && delay !== undefined) timer = window.setTimeout(() => ask(attempt + 1), delay);
        });
    };
    ask(0);
    // Woanders entsperrt (Einstellungen) → Dialog ist überflüssig.
    const unsubscribe = securityService.onAvailable(() => {
      asked.current = true;
      setOpen(false);
    });
    return () => {
      alive = false;
      window.clearTimeout(timer);
      unsubscribe();
    };
  }, [enabled]);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t("settings.security.startupTitle")}</DialogTitle>
          <DialogDescription>{t("settings.security.startupHint")}</DialogDescription>
        </DialogHeader>
        <VaultUnlockForm inputId="startup-unlock-password" autoFocus onUnlocked={() => setOpen(false)} />
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
            {t("settings.security.later")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
