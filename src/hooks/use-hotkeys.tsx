/**
 * Globale Tastenkürzel und Befehlspalette. Hängt einmal an `AppRoot`, damit die Kürzel auf jeder Seite
 * gelten, aber nicht im Einrichtungsassistenten und nicht, solange ein anderer Dialog offen ist.
 */

import * as React from "react";
import { useNavigate } from "react-router";
import { CommandPalette } from "@/components/command-palette/command-palette";
import { ShortcutHelp } from "@/components/command-palette/shortcut-help";
import { NAV_ITEMS } from "@/components/layout/app-sidebar";
import { toast } from "@/components/ui/toast";
import { useTheme } from "@/components/theme-provider";
import { runActionFromKey } from "@/hooks/use-actions";
import { useI18n } from "@/i18n";
import { isTypingTarget, matchHotkey, pageIndexOf, type HotkeyId } from "@/lib/hotkeys";
import { buildPaletteEntries, type PaletteEntry } from "@/lib/palette-entries";
import { useActionsStore } from "@/stores/useActionsStore";
import { useUiStore } from "@/stores/useUiStore";

/** Ist irgendein Dialog offen? (Palette und Hilfe prüft der Aufrufer vorher selbst.) */
function foreignDialogOpen(): boolean {
  return document.querySelector('[role="dialog"], [role="alertdialog"]') !== null;
}

export function GlobalHotkeys({ disabled }: { disabled: boolean }): React.JSX.Element | null {
  const { t } = useI18n();
  const navigate = useNavigate();
  const { resolvedTheme, setTheme } = useTheme();
  const toggleSidebar = useUiStore((s) => s.toggleSidebar);
  const toggleStreamerMode = useUiStore((s) => s.toggleStreamerMode);
  const actions = useActionsStore((s) => s.items);
  const loadActions = useActionsStore((s) => s.load);
  const [paletteOpen, setPaletteOpen] = React.useState(false);
  const [helpOpen, setHelpOpen] = React.useState(false);

  const flipTheme = React.useCallback(() => setTheme(resolvedTheme === "dark" ? "light" : "dark"), [resolvedTheme, setTheme]);

  const runAction = React.useCallback(
    async (id: string, name: string) => {
      try {
        const result = await runActionFromKey(id);
        if (result.status === "ok") toast.success(t("actions.testDone", { name }));
        else toast.warning(t("actions.testProblems", { name }));
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
      }
    },
    [t],
  );

  const select = React.useCallback(
    (entry: PaletteEntry) => {
      const target = entry.target;
      switch (target.type) {
        case "navigate":
          void navigate(target.to);
          break;
        case "toggleTheme":
          flipTheme();
          break;
        case "toggleStreamerMode":
          toggleStreamerMode();
          break;
        case "toggleSidebar":
          toggleSidebar();
          break;
        case "showHelp":
          setHelpOpen(true);
          break;
        case "runAction":
          void runAction(target.actionId, target.name);
          break;
      }
    },
    [navigate, flipTheme, toggleStreamerMode, toggleSidebar, runAction],
  );

  const handle = React.useCallback(
    (id: HotkeyId) => {
      const pageIndex = pageIndexOf(id);
      if (pageIndex !== null) {
        const item = NAV_ITEMS[pageIndex];
        if (item) void navigate(item.to);
        return;
      }
      switch (id) {
        case "palette":
          setHelpOpen(false);
          setPaletteOpen((open) => !open);
          break;
        case "help":
          setPaletteOpen(false);
          setHelpOpen((open) => !open);
          break;
        case "settings":
          void navigate("/settings");
          break;
        case "theme":
          flipTheme();
          break;
        case "streamerMode":
          toggleStreamerMode();
          break;
      }
    },
    [navigate, flipTheme, toggleStreamerMode],
  );

  React.useEffect(() => {
    if (disabled) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.isComposing) return;
      const def = matchHotkey(event, isTypingTarget(event.target));
      if (def === null) return;
      // Eigene Dialoge (Palette/Hilfe) dürfen ihr Kürzel zum Schließen wiederverwenden; fremde Dialoge nicht stören.
      const ownOpen = paletteOpen || helpOpen;
      if (!ownOpen && foreignDialogOpen()) return;
      if (ownOpen && def.id !== "palette" && def.id !== "help") return;
      event.preventDefault();
      handle(def.id);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [disabled, paletteOpen, helpOpen, handle]);

  React.useEffect(() => {
    if (paletteOpen) void loadActions();
  }, [paletteOpen, loadActions]);

  const entries = React.useMemo(() => buildPaletteEntries(t, actions), [t, actions]);

  if (disabled) return null;
  return (
    <>
      <CommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} entries={entries} onSelect={select} />
      <ShortcutHelp open={helpOpen} onOpenChange={setHelpOpen} />
    </>
  );
}
