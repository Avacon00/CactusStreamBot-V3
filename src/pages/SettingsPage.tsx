/**
 * SettingsPage (§07): Abschnitt-Navigation links, Inhalt rechts.
 * Routen: /settings und /settings/:section — Deep-Links bleiben stabil.
 * Suche (§07): filtert die Navigation über den Abschnittstitel (aktive
 * Sprache) plus eine DE/EN-Synonymtabelle. Enter springt zum ersten Treffer
 * und verschiebt den Fokus in den Inhaltsbereich; Esc leert das Feld.
 * Kein Treffer → ehrlicher Hinweis (searchNoResult), keine Sammelabstellung.
 */

import * as React from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router";
import {
  Bell,
  ChevronDown,
  ChevronRight,
  Cloud,
  Download,
  Gamepad2,
  Gift,
  KeyRound,
  LifeBuoy,
  Link2,
  Monitor,
  Music,
  Palette,
  Radio,
  Search,
  Volume2,
} from "lucide-react";
import { UnsavedChangesDialog } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { PageHeader } from "@/components/layout/page-header";
import { useI18n } from "@/i18n";
import { cn } from "@/lib/utils";
import { SETTINGS_TINTS } from "@/lib/page-tint";
import { isAnyUnsavedDirty, resetAllUnsaved, saveAllUnsaved } from "@/stores/useUnsavedStore";

import { AccountsSection } from "./settings/sections/accounts-section";
import { ObsSection } from "./settings/sections/obs-section";
import { AppearanceSection } from "./settings/sections/appearance-section";
import { AudioSection } from "./settings/sections/audio-section";
import { TtsSection } from "./settings/sections/tts-section";
import { SongRequestsSection } from "./settings/sections/song-requests-section";
import { LoyaltySection } from "./settings/sections/loyalty-section";
import { AlertsSection } from "./settings/sections/alerts-section";
import { SecuritySection } from "./settings/sections/security-section";
import { BackupSection } from "./settings/sections/backup-section";
import { LocalControlSection } from "./settings/sections/local-control-section";
import { CloudSyncSection } from "./settings/sections/cloud-sync-section";
import { SupportSection } from "./settings/sections/support-section";
import { isSettingsSectionId, type SettingsSectionId } from "./settings/section-ids";
import { EXTERNAL_FEATURES, sectionMatches } from "@/lib/search-index";

const SECTIONS: Array<{ id: SettingsSectionId; icon: React.ComponentType<{ className?: string }>; component: React.ComponentType }> = [
  { id: "support", icon: LifeBuoy, component: SupportSection },
  { id: "accounts", icon: Link2, component: AccountsSection },
  { id: "backup", icon: Download, component: BackupSection },
  { id: "appearance", icon: Palette, component: AppearanceSection },
  { id: "songRequests", icon: Music, component: SongRequestsSection },
  { id: "loyalty", icon: Gift, component: LoyaltySection },
  { id: "localControl", icon: Gamepad2, component: LocalControlSection },
  { id: "tts", icon: Radio, component: TtsSection },
  { id: "obs", icon: Monitor, component: ObsSection },
  { id: "cloudSync", icon: Cloud, component: CloudSyncSection },
  { id: "security", icon: KeyRound, component: SecuritySection },
  { id: "audio", icon: Volume2, component: AudioSection },
  { id: "alerts", icon: Bell, component: AlertsSection },
];

export default function SettingsPage(): React.JSX.Element {
  const { t } = useI18n();
  const { section } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const [query, setQuery] = React.useState("");
  const [showSections, setShowSections] = React.useState(false);
  const [pendingCollapse, setPendingCollapse] = React.useState<SettingsSectionId | null>(null);
  const [collapseError, setCollapseError] = React.useState<string>();

  // SECTIONS ist ein nicht-leeres Modul-Literal — der Fallback ist defensiv
  // (noUncheckedIndexedAccess verlangt eine Verengung).
  const fallback = SECTIONS.find((s) => s.id === "accounts") ?? SECTIONS[0];
  if (!fallback) {
    throw new Error("settings sections must not be empty");
  }
  const active = SECTIONS.find((s) => s.id === section) ?? fallback;
  /**
   * Unbekannte Section-ID in der URL (Befund 11.11.): bisher wurde still die
   * Fallback-Section gerendert, während `/settings/<unbekannt>` in der
   * Adresszeile stehen blieb — Deep-Link und Anzeige widersprachen sich, und
   * „Zurück" landete erneut auf der ungültigen URL.
   *
   * Gewählte Variante: Redirect per `replace` auf die Fallback-Section aus der
   * geteilten ID-Liste (section-ids.ts). Der NotFound-Pfad der App passt hier
   * nicht, weil die Route `/settings/:section` jede Zeichenkette matcht und
   * `*` damit nie erreicht wird; `replace` (statt `push`) vermeidet zudem einen
   * Back-Loop zwischen ungültiger und korrigierter URL.
   */
  const unknownSection = section !== undefined && !isSettingsSectionId(section);
  React.useEffect(() => {
    if (unknownSection) navigate(`/settings/${fallback.id}`, { replace: true });
  }, [unknownSection, navigate, fallback.id]);

  // Alle Abschnitte stehen untereinander, jeder einklappbar (Prototyp). Nur geöffnete
  // Abschnitte werden gemountet — so laden geschlossene weder Daten noch Geräte.
  const [open, setOpen] = React.useState<Set<SettingsSectionId>>(() => new Set<SettingsSectionId>([active.id, "appearance"]));
  const sectionRefs = React.useRef<Partial<Record<SettingsSectionId, HTMLElement | null>>>({});
  const handledLocation = React.useRef<string | undefined>(undefined);
  const activeOpen = open.has(active.id);
  React.useEffect(() => {
    if (unknownSection) return;
    setOpen((prev) => (prev.has(active.id) ? prev : new Set(prev).add(active.id)));
  }, [active.id, location.key, unknownSection]);

  React.useEffect(() => {
    if (!section || unknownSection || !activeOpen || handledLocation.current === location.key) return;
    const frame = requestAnimationFrame(() => {
      const panel = sectionRefs.current[active.id];
      const targetId = new URLSearchParams(location.search).get("focus");
      const requested = targetId ? document.getElementById(targetId) : null;
      const target = requested && panel?.contains(requested) ? requested : panel?.querySelector("h2");
      if (!target) return;
      handledLocation.current = location.key;
      const reduced = document.documentElement.dataset.reducedMotion === "true" ||
        window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      target.focus({ preventScroll: true });
      target.scrollIntoView?.({ behavior: reduced ? "auto" : "smooth", block: "start" });
    });
    return () => cancelAnimationFrame(frame);
  }, [active.id, activeOpen, location.key, location.search, section, unknownSection]);

  const toggleOpen = (id: SettingsSectionId): void => {
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggle = (id: SettingsSectionId): void => {
    if (open.has(id) && isAnyUnsavedDirty(id)) {
      setCollapseError(undefined);
      setPendingCollapse(id);
    } else {
      toggleOpen(id);
    }
  };

  const finishCollapse = (id: SettingsSectionId): void => {
    toggleOpen(id);
    setPendingCollapse(null);
  };

  const normalized = query.trim().toLowerCase();
  const visible = normalized === ""
    ? SECTIONS
    : SECTIONS.filter((s) => sectionMatches(s.id, normalized, t(`settings.sections.${s.id}`)));
  const externalMatches = normalized === ""
    ? []
    : EXTERNAL_FEATURES.filter((item) =>
        t(item.labelKey).toLowerCase().includes(normalized) ||
        item.keywords.some((kw) => kw.includes(normalized)),
      );

  const goTo = (id: SettingsSectionId): void => {
    setShowSections(false);
    navigate(`/settings/${id}`);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>): void => {
    if (e.key === "Enter") {
      // Nur bei echter Suche springen — Enter im leeren Feld darf nicht
      // überraschend zur ersten Section navigieren.
      if (normalized === "") return;
      const first = visible[0];
      if (first) {
        e.preventDefault();
        goTo(first.id);
      }
    } else if (e.key === "Escape") {
      setQuery("");
      setShowSections(false);
    }
  };

  return (
    <div className="@container/settings">
      <PageHeader title={t("settings.heading")} subtitle={t("settings.subheading")} />
      <div className="flex flex-col gap-4 @[62rem]/settings:flex-row">
        <nav className="shrink-0 rounded-xl bg-card p-2.5 shadow-[0_0_0_1px_var(--border)] @[62rem]/settings:sticky @[62rem]/settings:top-0 @[62rem]/settings:w-60 @[62rem]/settings:self-start" aria-label={t("settings.title")}>
          <div className="relative mb-2">
            <Search aria-hidden="true" className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              type="search"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setShowSections(true);
              }}
              onKeyDown={onKeyDown}
              placeholder={t("settings.searchPlaceholder")}
              aria-label={t("settings.searchPlaceholder")}
              className="h-8 pl-7 pr-2 text-xs"
            />
          </div>
          <button
            type="button"
            className="flex w-full items-center justify-between gap-2 rounded-xl border border-border px-3 py-2 text-left text-sm font-medium focus-visible:ring-2 focus-visible:ring-ring @[62rem]/settings:hidden"
            aria-expanded={showSections}
            aria-controls="settings-section-list"
            onClick={() => setShowSections((expanded) => !expanded)}
          >
            {t("settings.sectionPicker", { section: t(`settings.sectionTitles.${active.id}`) })}
            <ChevronDown aria-hidden="true" className={cn("size-4 shrink-0", showSections && "rotate-180")} />
          </button>
          <div
            id="settings-section-list"
            className={cn(showSections ? "mt-2" : "hidden", "@[62rem]/settings:mt-0 @[62rem]/settings:block")}
          >
            {visible.length === 0 ? (
              <p className="rounded-lg border border-border p-3 text-caption text-muted-foreground" role="status">
                {t("settings.searchNoResult", { query: query.trim() })}
              </p>
            ) : (
              <ul className="grid gap-0.5 sm:grid-cols-2 @[62rem]/settings:grid-cols-1">
                {visible.map(({ id }) => (
                  <li key={id}>
                    <button
                      type="button"
                      onClick={() => goTo(id)}
                      aria-current={active.id === id ? "page" : undefined}
                      className={cn(
                        "flex min-h-8 w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[length:13px] leading-snug transition-colors",
                        active.id === id
                          ? "bg-sidebar-accent font-semibold text-sidebar-accent-foreground"
                          : "font-medium text-muted-foreground hover:bg-sidebar-accent/60 hover:text-foreground",
                      )}
                    >
                      {t(`settings.sectionTitles.${id}`)}
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {externalMatches.length > 0 ? (
              <div className="mt-3 rounded-lg border border-border/80 bg-secondary/25 p-2.5">
                <p className="mb-1.5 text-meta font-medium text-muted-foreground">
                  {t("settings.searchOtherPages")}
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {externalMatches.map((item) => (
                    <Link
                      key={item.to}
                      to={item.to}
                      className="inline-flex items-center rounded-md border border-border bg-card px-2 py-1 text-caption font-medium transition-colors hover:bg-accent hover:text-accent-foreground"
                    >
                      {t(item.labelKey)}
                    </Link>
                  ))}
                </div>
              </div>
            ) : null}
          </div>
        </nav>
        <div className="flex min-w-0 flex-1 flex-col gap-3">
          {/* Bei ungültiger URL keine Section mounten — der Redirect läuft schon. */}
          {unknownSection
            ? null
            : SECTIONS.map(({ id, icon: Icon, component: Component }) => {
                const expanded = open.has(id);
                return (
                  <section
                    key={id}
                    id={`settings-${id}`}
                    ref={(el) => {
                      sectionRefs.current[id] = el;
                    }}
                    className={cn(`tint-${SETTINGS_TINTS[id] ?? "lila"}`, "scroll-mt-4 overflow-hidden rounded-xl bg-card shadow-[0_0_0_1px_var(--border)]")}
                  >
                    <h2 tabIndex={-1} className="focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring">
                      <button
                        type="button"
                        aria-expanded={expanded}
                        aria-controls={`settings-body-${id}`}
                        onClick={() => toggle(id)}
                        className="flex w-full items-center gap-3 bg-[var(--tint-f)] px-4 py-2.5 text-left text-[var(--tint-i)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                      >
                        <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg bg-[var(--tint-s)]">
                          <Icon aria-hidden="true" className="size-4" />
                        </span>
                        <span className="flex min-w-0 flex-1 flex-col leading-snug"><span className="font-display text-[length:15px] font-semibold">{t(`settings.sectionTitles.${id}`)}</span><span className="text-[length:12.5px] font-normal opacity-85">{t(`settings.sectionHints.${id}`)}</span></span>
                        <ChevronRight aria-hidden="true" className={cn("size-4 shrink-0 transition-transform", expanded && "rotate-90")} />
                      </button>
                    </h2>
                    {expanded ? (
                      <div id={`settings-body-${id}`} className="settings-acc-body px-4 pb-4 pt-3">
                        <Component />
                      </div>
                    ) : null}
                  </section>
                );
              })}
        </div>
      </div>
      <UnsavedChangesDialog
        open={pendingCollapse !== null}
        onOpenChange={(next) => { if (!next) setPendingCollapse(null); }}
        onSave={async () => {
          if (pendingCollapse === null) return;
          await saveAllUnsaved(t("settings.saveFailed"), pendingCollapse);
          finishCollapse(pendingCollapse);
        }}
        onDiscard={() => {
          if (pendingCollapse === null) return;
          resetAllUnsaved(pendingCollapse);
          finishCollapse(pendingCollapse);
        }}
        onError={(error) => setCollapseError(error instanceof Error ? error.message : t("settings.saveFailed"))}
        description={collapseError ? `${t("common.unsavedChangesBody")} ${collapseError}` : undefined}
      />
    </div>
  );
}
