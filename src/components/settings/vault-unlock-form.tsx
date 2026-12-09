/**
 * Passwortfeld zum Entsperren des Tresors. Geteilt vom Einrichtungsassistenten und vom
 * Entsperr-Dialog beim App-Start; Fehlermarken aus Rust werden wie in den Einstellungen übersetzt.
 */

import * as React from "react";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { useI18n } from "@/i18n";
import { securityService } from "@/services/security";

export function VaultUnlockForm({
  inputId,
  onUnlocked,
  autoFocus = false,
}: {
  inputId: string;
  onUnlocked: () => void;
  autoFocus?: boolean;
}): React.JSX.Element {
  const { t } = useI18n();
  const [password, setPassword] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  async function unlock(): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      await securityService.unlock(password);
      setPassword("");
      onUnlocked();
    } catch (cause) {
      const raw = cause instanceof Error ? cause.message : String(cause);
      if (raw.includes("wrong-password")) setError(t("settings.security.wrongPassword"));
      else if (raw.includes("rate-limited")) setError(t("settings.security.tooManyAttempts"));
      else setError(raw);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      className="space-y-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (password && !busy) void unlock();
      }}
    >
      <Field>
        <FieldLabel htmlFor={inputId}>{t("settings.security.password")}</FieldLabel>
        <div className="flex gap-2">
          <Input
            id={inputId}
            type="password"
            autoComplete="current-password"
            autoFocus={autoFocus}
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
          <Button type="submit" busy={busy} disabled={!password}>
            {t("settings.security.unlock")}
          </Button>
        </div>
      </Field>
      {error ? (
        <p role="alert" className="text-caption text-destructive-text">
          {error}
        </p>
      ) : null}
    </form>
  );
}
