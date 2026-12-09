/**
 * AppShell (§07/§08): Sidebar links, Inhalt rechts (Prototyp: keine Topbar — Sprache/Darstellung liegen in den Einstellungen).
 * - Mindestfenster 1100×700 bleibt bedienbar: unter 1280px Breite kann die Sidebar
 *   eingeklappt werden; kein horizontaler Scroll.
 * - Arbeitsflächen, keine Marketing-Landingpages.
 */

import { Outlet, useLocation } from "react-router";
import { AppSidebar } from "@/components/layout/app-sidebar";
import { PersistentAudioLayer } from "@/components/layout/persistent-audio-layer";
import { ScrollArea } from "@/components/ui/scroll-area";
import { useI18n } from "@/i18n";
import { useUiStore } from "@/stores/useUiStore";
import { cn } from "@/lib/utils";
import { pageTintFor } from "@/lib/page-tint";

export function AppShell(): React.JSX.Element {
  const { t } = useI18n();
  const sidebarCollapsed = useUiStore((s) => s.sidebarCollapsed);
  const pageTint = pageTintFor(useLocation().pathname);

  return (
    <div className="app-glass-backdrop flex h-full min-h-0 overflow-hidden bg-background">
      {/* Skip-Link (§08): erstes fokussierbares Element, sichtbar bei Tastaturfokus.
          WICHTIG: preventDefault — unter HashRouter würde ein echter Hash-Sprung
          (#main-content) die aktuelle Route durch den Catch-all ersetzen. */}
      <a
        href="#main-content"
        className="skip-link"
        onClick={(e) => {
          e.preventDefault();
          document.getElementById("main-content")?.focus();
        }}
      >
        {t("nav.skipToContent")}
      </a>
      <AppSidebar />
      <div className="flex min-w-0 flex-1 flex-col">
        <main
          className={cn("min-h-0 min-w-0 flex-1", !sidebarCollapsed && "lg:pl-0")}
          id="main-content"
          tabIndex={-1}
        >
          <ScrollArea className="h-full">
            <div
              className={cn("relative mx-auto w-full max-w-[2560px] p-4 lg:px-6 lg:py-5", pageTint && `tint-${pageTint}`)}
              data-page-tint={pageTint ?? undefined}
            >
              <Outlet />
              <PersistentAudioLayer />
            </div>
          </ScrollArea>
        </main>
      </div>
    </div>
  );
}
