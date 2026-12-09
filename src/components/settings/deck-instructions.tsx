/**
 * Anleitung zur Stream-Deck-Kopplung mit Knopf zum mitgelieferten Plugin-Ordner. Vorher stand dort nur
 * der Repo-Pfad `integrations/streamdeck`, den es in einer installierten App gar nicht gibt.
 */

import * as React from "react";
import { FolderOpen } from "lucide-react";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";
import { useI18n } from "@/i18n";
import { appService } from "@/services/app";

export function DeckInstructions(): React.JSX.Element {
  const { t } = useI18n();
  const [busy, setBusy] = React.useState(false);

  async function openFolder(): Promise<void> {
    setBusy(true);
    try {
      await appService.openPath("streamdeck");
    } catch {
      toast.error(t("deck.pluginFolderMissing"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-2">
      <p className="text-caption text-muted-foreground">{t("deck.instructions")}</p>
      <Button type="button" variant="outline" size="sm" busy={busy} disabled={busy} onClick={() => void openFolder()}>
        <FolderOpen aria-hidden="true" className="size-4" />
        {t("deck.openPluginFolder")}
      </Button>
    </div>
  );
}
