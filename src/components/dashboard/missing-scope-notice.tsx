/**
 * Hinweis „Für diese Funktion fehlt ein Twitch-Recht“ mit Weg zur Neu-Verbindung. Erscheint nur, wenn die
 * gespeicherten Scopes belegen, dass ein nötiges Recht fehlt (sonst nichts).
 */

import * as React from "react";
import { Alert } from "@/components/ui/alert";
import { AppLink } from "@/components/ui/app-link";
import { useMissingTwitchScopes } from "@/hooks/use-twitch-scopes";
import { useI18n } from "@/i18n";
import { useUiStore } from "@/stores/useUiStore";

export function MissingScopeNotice({ required }: { required: readonly string[] }): React.JSX.Element | null {
  const { t } = useI18n();
  const missing = useMissingTwitchScopes(required);
  if (missing === null || missing.length === 0) return null;
  return (
    <Alert variant="warning" data-testid="missing-scope-notice">
      {t("twitchErrors.missingScope")}{" "}
      <AppLink
        to="/settings/accounts"
        onClick={() => useUiStore.getState().requestAccountEditor("twitch")}
        className="font-medium text-foreground underline underline-offset-2 hover:text-primary"
      >
        {t("twitchErrors.reconnectLink")}
      </AppLink>
    </Alert>
  );
}
