import { UpdateCard } from "@/pages/settings/sections/update-card";
/**
 * App-Shell-Router (§07) — seit Welle 13 als DATA-ROUTER.
 *
 * Warum migriert: der Ungespeicherte-Änderungen-Guard verlangt `useBlocker`
 * (Briefing md:176: „bei Navigation und Schließen"). `useBlocker` existiert nur
 * im Data-Router, nicht im declarativen `<HashRouter>`. Migriert wird deshalb
 * `createHashRouter` + `RouterProvider` — am URL-Schema (`#/…`) und an den Pfaden
 * ändert sich nichts: der Hash-Router funktioniert auf dem tauri://-Protokoll
 * (Produktion), im Dev auf localhost und überlebt Reloads ohne Server-Fallback.
 *
 * Zuordnung der alten Struktur:
 * - `<Routes>`/`<Route>`  → RouteObject-Baum `APP_ROUTES` (dieselben Pfad-Routen,
 *   dieselben Lazy-Seiten, dieselbe Suspense-+ErrorBoundary-Hülle).
 * - `<AppRoutes>`         → Root-Layout-Route `AppRoot`. Sie liegt ÜBER allen
 *   Seiten einschließlich `/wizard` und mountt genau einmal; Fehlerbanner,
 *   persistent-audio-layer (§16), close-app-dialog (§176) und der
 *   Navigations-Guard hängen damit an derselben Stelle wie vorher und überleben
 *   jeden Seitenwechsel. Der Guard SITZT im Router-Kontext (requirement von
 *   useBlocker), die übrigen drei bleiben außerhalb der Seiten-Routen.
 * - Overlay-Routen gehören NICHT in die App (Gateway-Seiten, §15).
 *
 * Reichweite des Guards (ehrliche Grenze, Welle 13):
 * Er greift für jede Änderung, die über den Settings-Draft läuft — dashboard.
 * layout (DashboardPage), appearance- und audio-section. Nicht erfasst sind
 * Formulare mit eigenem lokalen State und eigenem Persistenzweg (tts-section,
 * accounts-, obs-, backup-, cloud-sync-, local-control-, security-,
 * song-requests-, support-section): ihre Werte liegen nicht im Draft, und
 * `AppSettings` (packages/contracts) hat kein TTS-/Provider-Feld, das man
 * dafür hätte nutzen können. Sie bleiben offener Punkt, nicht Vergessen.
 */

import * as React from "react";
import {
  Outlet,
  RouterProvider,
  createHashRouter,
  useLocation,
  useNavigate,
  type RouteObject,
} from "react-router";
import { AlertTriangle, RefreshCw } from "lucide-react";

import { AppShell } from "@/components/layout/app-shell";
import { CloseAppDialog } from "@/components/layout/close-app-dialog";
import { VaultUnlockDialog } from "@/components/layout/vault-unlock-dialog";
import { UnsavedChangesGuard } from "@/components/layout/unsaved-changes-guard";
import { Button } from "@/components/ui/button";
import { useAppRuntime } from "@/hooks/use-app-runtime";
import { GlobalHotkeys } from "@/hooks/use-hotkeys";
import { useI18n } from "@/i18n";
import { readWizardCheckpoint, WizardNavigationContext, type WizardDestination, type WizardExit, type WizardStatus } from "@/lib/wizard-progress";
import { preloadPages } from "@/lib/preload-pages";
import { settingsRepo } from "@/services/database/repositories/settings";

const loadSetupWizard = () => import("@/pages/SetupWizard");
const loadDashboardPage = () => import("@/pages/DashboardPage");
const loadCommandsPage = () => import("@/pages/CommandsPage");
const loadActionsPage = () => import("@/pages/ActionsPage");
const loadModerationPage = () => import("@/pages/ModerationPage");
const loadCommunityPage = () => import("@/pages/CommunityPage");
const loadStatsPage = () => import("@/pages/StatsPage");
const loadSoundboardPage = () => import("@/pages/SoundboardPage");
const loadOverlaysPage = () => import("@/pages/OverlaysPage");
const loadSettingsPage = () => import("@/pages/SettingsPage");

const SetupWizard = React.lazy(loadSetupWizard);
const DashboardPage = React.lazy(loadDashboardPage);
const CommandsPage = React.lazy(loadCommandsPage);
const ActionsPage = React.lazy(loadActionsPage);
const ModerationPage = React.lazy(loadModerationPage);
const CommunityPage = React.lazy(loadCommunityPage);
const StatsPage = React.lazy(loadStatsPage);
const SoundboardPage = React.lazy(loadSoundboardPage);
const OverlaysPage = React.lazy(loadOverlaysPage);
const SettingsPage = React.lazy(loadSettingsPage);

/** Reihenfolge = wahrscheinlichster nächster Klick zuerst; der Wizard gehört nicht dazu. */
const PRELOAD_ORDER = [
  loadSettingsPage,
  loadSoundboardPage,
  loadDashboardPage,
  loadModerationPage,
  loadCommunityPage,
  loadCommandsPage,
  loadActionsPage,
  loadStatsPage,
  loadOverlaysPage,
] as const;

interface ErrorBoundaryProps {
  children: React.ReactNode;
}

interface ErrorBoundaryState {
  error: Error | null;
}

/** Sichtbarer, wiederholbarer Fehler — nicht ausschließlich console.error (§08). */
class PageErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    // Zusätzlich loggen — die sichtbare Meldung ersetzt das Logging nicht, umgekehrt schon.
    console.error("Seitenfehler", error, info.componentStack);
  }

  render(): React.ReactNode {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <PageErrorView
        error={error}
        onRetry={() => {
          this.setState({ error: null });
          window.location.reload();
        }}
      />
    );
  }
}

/** Fehleransicht als Funktion-Komponente, damit sie t() nutzen kann (§27). */
function PageErrorView({ error, onRetry }: { error: Error; onRetry: () => void }): React.JSX.Element {
  const { t } = useI18n();
  return (
    <div className="flex flex-col items-center justify-center gap-3 p-12 text-center">
      <AlertTriangle aria-hidden="true" className="size-8 text-destructive-text" />
      <h2 className="text-card-title">{t("errors.pageLoad.title")}</h2>
      <p className="max-w-md text-caption text-muted-foreground break-ids">{error.message}</p>
      <Button variant="outline" onClick={onRetry}>
        <RefreshCw aria-hidden="true" className="size-4" />
        {t("errors.pageLoad.retry")}
      </Button>
    </div>
  );
}

function PageSuspenseFallback(): React.JSX.Element {
  const { t } = useI18n();
  return (
    <div className="flex h-full items-center justify-center p-12 text-muted-foreground" role="status">
      {t("common.loading")}
    </div>
  );
}

/**
 * Dieselbe Hülle wie vorher pro Route: Suspense-Fallback, dann ErrorBoundary.
 * Als Element (nicht als `Component`-Feld) geschrieben, damit der Aufbau
 * identisch bleibt — der Data-Router würde `Component`/`errorElement` ebenfalls
 * anbieten, aber die Fehler-Grenze ist hier bewusst Seiten- und nicht Router-Ebene.
 */
function lazyPage(Page: React.ComponentType): React.JSX.Element {
  return (
    <React.Suspense fallback={<PageSuspenseFallback />}>
      <PageErrorBoundary>
        <Page />
      </PageErrorBoundary>
    </React.Suspense>
  );
}

/** Catch-all wie vorher: verständliche Meldung + Rückweg zum Dashboard (§08). */
function NotFoundPage(): React.JSX.Element {
  const { t } = useI18n();
  const navigate = useNavigate();
  return (
    <div className="flex flex-col items-center gap-3 p-12 text-center">
      <h1 className="text-page-title">{t("errors.pageNotFound.title")}</h1>
      <p className="text-caption text-muted-foreground">{t("errors.pageNotFound.body")}</p>
      <Button variant="outline" onClick={() => navigate("/")}>
        {t("nav.dashboard")}
      </Button>
    </div>
  );
}

export function App(): React.JSX.Element {
  return <RouterProvider router={appRouter} />;
}

/**
 * Root-Layout-Route: der ehemalige `<AppRoutes>`-Inhalt. Sie ist der einzige
 * Ort, an dem Fenster-Ebene (Banner, Audio, Beenden-Dialog, Navigations-Guard)
 * und Seiten-Routen zusammenkommen — deshalb mountet sie genau einmal und die
 * Browser-/Tauri-weiten Aktionen funktionieren in JEDEM Pfad, auch im Wizard.
 */
export function AppRoot(): React.JSX.Element {
  const { t } = useI18n();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  // Gesamte Laufzeit (§4.9): DB→Settings→Plattformen→Scheduler→Guards.
  const { dbReady, dbError, closeRequest } = useAppRuntime();
  const [wizard, setWizard] = React.useState<WizardStatus>("checking");
  const [wizardError, setWizardError] = React.useState<Error | null>(null);
  const [wizardAttempt, retryWizard] = React.useReducer((attempt: number) => attempt + 1, 0);

  // Seiten-Code im Leerlauf vorladen, sobald die App läuft und kein Wizard im Weg ist: der erste
  // Klick auf eine Seite wartet dann nicht mehr auf das Nachladen. In Tests aus (lädt sonst alle Seiten).
  React.useEffect(() => {
    if (import.meta.env.MODE === "test" || wizard === "checking" || wizard === "required") return;
    return preloadPages(PRELOAD_ORDER);
  }, [wizard]);

  React.useEffect(() => {
    if (!dbReady) return;
    let cancelled = false;
    setWizardError(null);
    void settingsRepo
      .getAll()
      .then((all) => {
        if (cancelled) return;
        const { completed, progress } = readWizardCheckpoint(all);
        setWizard(completed ? "completed" : progress.deferred ? "deferred" : "required");
      })
      .catch((error: unknown) => {
        if (!cancelled) setWizardError(error instanceof Error ? error : new Error(String(error)));
      });
    return () => {
      cancelled = true;
    };
  }, [dbReady, wizardAttempt]);

  const onWizardExit = React.useCallback((outcome: WizardExit, destination?: WizardDestination) => {
    setWizard(outcome);
    const target = destination ?? "/";
    if (pathname !== target) void navigate(target, { replace: true });
  }, [navigate, pathname]);
  const wizardNavigation = React.useMemo(() => ({ status: wizard, onExit: onWizardExit }), [wizard, onWizardExit]);

  let page = <Outlet />;
  if (dbError === null && wizard === "checking") {
    page = wizardError ? (
      <PageErrorView error={wizardError} onRetry={retryWizard} />
    ) : (
      <PageSuspenseFallback />
    );
  } else if (wizard === "required") {
    page = (
      <React.Suspense fallback={<PageSuspenseFallback />}>
        <PageErrorBoundary>
          <SetupWizard />
        </PageErrorBoundary>
      </React.Suspense>
    );
  }

  return (
    <WizardNavigationContext.Provider value={wizardNavigation}>
      {/* DB-Bootstrap-Fehler sichtbar statt stiller toter Laufzeit (§08). */}
      {dbError !== null && (
        <div
          role="alert"
          className="flex items-center gap-2 border-b border-destructive/40 bg-destructive/10 px-4 py-2 text-sm text-destructive-text"
        >
          <AlertTriangle aria-hidden="true" className="size-4 shrink-0" />
          <span className="break-ids">
            {t("errors.pageLoad.title")}: {dbError}
          </span>
        </div>
      )}
      {page}
      {/* AUSSERHALB der Seiten-Routen: Schließen ist global, auch im Wizard (§176). */}
      <CloseAppDialog
        open={closeRequest.open}
        onOpenChange={closeRequest.onOpenChange}
        trayAvailable={closeRequest.trayAvailable}
        isDirty={closeRequest.isDirty}
      />
      {/* Tresor beim Start entsperren — nicht im Wizard, der hat sein eigenes Feld. */}
      {dbReady && wizard === "completed" && <UpdateCard startup />}
      <VaultUnlockDialog enabled={dbReady && (wizard === "completed" || wizard === "deferred")} />
      {/* Navigation ist die zweite Hälfte des Guards (§176): Blocker + Dialog. */}
      <UnsavedChangesGuard />
      <GlobalHotkeys disabled={pathname === "/wizard" || wizard === "required" || wizard === "checking"} />
    </WizardNavigationContext.Provider>
  );
}

/**
 * Routenbaum (§07). Bewusst als Datenstruktur statt JSX: der Data-Router nimmt
 * RouteObjects, und die Struktur ist identisch mit der bisherigen — ein
 * pfadloses Root-Layout, darunter `/wizard` und das pfadlose Seiten-Layout
 * `AppShell` mit absoluten Pfaden inkl. Catch-all.
 */
export const APP_ROUTES: RouteObject[] = [
  {
    element: <AppRoot />,
    children: [
      { path: "/wizard", element: lazyPage(SetupWizard) },
      {
        element: <AppShell />,
        children: [
          { path: "/", element: lazyPage(DashboardPage) },
          { path: "/commands", element: lazyPage(CommandsPage) },
          { path: "/actions", element: lazyPage(ActionsPage) },
          { path: "/moderation", element: lazyPage(ModerationPage) },
          { path: "/community", element: lazyPage(CommunityPage) },
          { path: "/stats", element: lazyPage(StatsPage) },
          { path: "/soundboard", element: lazyPage(SoundboardPage) },
          { path: "/overlays", element: lazyPage(OverlaysPage) },
          { path: "/settings", element: lazyPage(SettingsPage) },
          { path: "/settings/:section", element: lazyPage(SettingsPage) },
          { path: "*", element: <NotFoundPage /> },
        ],
      },
    ],
  },
];

/**
 * Router-Instanz einmal pro Modul: `createHashRouter` abonniert beim Erzeugen
 * den History-Verlauf. Ein bei jedem Render neu erzeugter Router würde bei
 * StrictMode-Doppelinvokation einen lauschenden Router-Waisen zurücklassen —
 * und der Verlauf wäre bei jedem Remount leer.
 */
const appRouter = createHashRouter(APP_ROUTES);
