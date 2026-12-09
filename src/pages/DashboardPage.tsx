import * as React from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router";
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  pointerWithin,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DragEndEvent,
  type UniqueIdentifier,
} from "@dnd-kit/core";
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable } from "@dnd-kit/sortable";
import { alignDashboardRows, clearDashboardRowAlignment } from "./dashboard-row-align";
import { ArrowLeft, ArrowRight, ChevronDown, GripVertical, Settings2, X } from "lucide-react";
import type { DashboardMode, DashboardWidget, DashboardWidgetKind } from "@cactus/contracts";
import { DASHBOARD_MODES } from "@cactus/contracts";
import { CockpitHeader } from "@/components/dashboard/cockpit-header";
import {
  HEIGHT_TIER_TO_H,
  RESIZABLE_HEIGHT_WIDGETS,
  heightTierFromWidgetHeight,
  nextHeightTier,
} from "@/components/dashboard/widget-height";
import { WIDGET_MANAGER_ORDER, WidgetManagerPanel, type WidgetManagerItem } from "@/components/dashboard/widget-manager-panel";
import { WIDGET_COMPONENTS } from "@/components/dashboard/widgets";
import { Button, buttonVariants } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";
import { useCollapsedWidget } from "@/hooks/use-collapsed-widgets";
import { useI18n } from "@/i18n";
import { cn } from "@/lib/utils";
import { WizardNavigationContext } from "@/lib/wizard-progress";
import { settingsRepo } from "@/services/database/repositories/settings";
import { useSettingsStore } from "@/stores/useSettingsStore";
import { useCommunityStore } from "@/stores/useCommunityStore";
import { useSongRequestStore } from "@/stores/useSongRequestStore";

/**
 * Standardlayout = die sieben Widgets des Prototyps (Standard-Ansicht): Chat, Aktivität,
 * Hype Train, Song-Warteschlange, Verbindungen, Soundboard, Stream-Infos. Alle übrigen
 * Widgets der App stehen über „Bearbeiten → Widget hinzufügen" bereit.
 */
const DEFAULT_LAYOUT: DashboardWidget[] = [
  { id: "w-chat", kind: "chat", x: 0, y: 0, w: 8, h: 6 },
  { id: "w-activity", kind: "activity-feed", x: 8, y: 0, w: 4, h: 4 },
  { id: "w-hype-train", kind: "hype-train", x: 8, y: 4, w: 4, h: 4 },
  { id: "w-songs", kind: "song-queue", x: 0, y: 8, w: 4, h: 6 },
  { id: "w-conn", kind: "connection-status", x: 4, y: 8, w: 4, h: 6 },
  { id: "w-soundboard", kind: "soundboard-quick", x: 8, y: 8, w: 4, h: 6 },
  { id: "w-stream-info", kind: "stream-info", x: 0, y: 14, w: 12, h: 3 },
];

/** Kinds der sieben Standard-Widgets (Standard-Ansicht des Prototyps). */
const DEFAULT_KINDS = new Set<string>(DEFAULT_LAYOUT.map((widget) => widget.kind));

const EXTRA_WIDGETS: DashboardWidget[] = [
  { id: "w-quick-actions", kind: "quick-actions", x: 8, y: 0, w: 4, h: 4 },
  { id: "w-live-queues", kind: "live-queues", x: 0, y: 6, w: 4, h: 6 },
  { id: "w-obs-stats", kind: "obs-stats", x: 8, y: 12, w: 4, h: 4 },
  { id: "w-goals", kind: "goals", x: 8, y: 16, w: 4, h: 4 },
  { id: "w-session", kind: "session-info", x: 0, y: 13, w: 4, h: 4 },
  { id: "w-alerts", kind: "alerts-preview", x: 4, y: 13, w: 4, h: 4 },
  { id: "w-system-load", kind: "system-load", x: 8, y: 16, w: 4, h: 4 },
  { id: "w-session-kpi", kind: "session-kpi", x: 0, y: 17, w: 4, h: 4 },
  { id: "w-chat-moderation", kind: "chat-moderation", x: 0, y: 21, w: 4, h: 6 },
  { id: "w-automod-queue", kind: "automod-queue", x: 4, y: 21, w: 4, h: 6 },
  { id: "w-shoutout-raid", kind: "shoutout-raid", x: 8, y: 21, w: 4, h: 6 },
  { id: "w-keylight", kind: "keylight", x: 0, y: 27, w: 4, h: 6 },
  { id: "w-creator-shortcuts", kind: "creator-shortcuts", x: 4, y: 27, w: 4, h: 4 },
];

const ADDABLE_WIDGETS: DashboardWidget[] = [...DEFAULT_LAYOUT, ...EXTRA_WIDGETS];

/**
 * Feste Ansichten wie in den Prototyp-Boards (ViewLive / ViewSetup / ViewModeration / ViewEnd).
 * „Standard" ist das gespeicherte persönliche Layout; die übrigen Ansichten zeigen genau diese
 * Widgets in dieser Anordnung (x/y/w/h im 12er-Raster; y/h steuern den Reihen-Ausgleich).
 */
type ModeSlot = [DashboardWidgetKind, number, number, number, number];
const MODE_SLOTS: Record<Exclude<DashboardMode, "default">, ModeSlot[]> = {
  live: [
    ["chat", 0, 0, 8, 6],
    ["connection-status", 8, 0, 4, 3],
    ["obs-stats", 8, 3, 4, 3],
    ["song-queue", 0, 6, 4, 6],
    ["activity-feed", 4, 6, 4, 6],
    ["soundboard-quick", 8, 6, 4, 6],
    ["stream-info", 0, 12, 12, 3],
  ],
  setup: [
    ["connection-status", 0, 0, 4, 6],
    ["obs-stats", 4, 0, 4, 6],
    ["system-load", 8, 0, 4, 6],
    ["stream-info", 0, 6, 12, 3],
  ],
  moderation: [
    ["chat", 0, 0, 8, 6],
    ["activity-feed", 8, 0, 4, 6],
    ["chat-moderation", 0, 6, 4, 6],
    ["automod-queue", 4, 6, 4, 6],
    ["shoutout-raid", 8, 6, 4, 6],
  ],
  end: [
    ["activity-feed", 0, 0, 4, 6],
    ["song-queue", 4, 0, 4, 6],
    ["session-kpi", 8, 0, 4, 3],
    ["shoutout-raid", 8, 3, 4, 3],
    ["stream-info", 0, 6, 12, 3],
  ],
};

function modeLayout(mode: Exclude<DashboardMode, "default">): DashboardWidget[] {
  return MODE_SLOTS[mode].map(([kind, x, y, w, h]) => ({ id: `mode-${mode}-${kind}`, kind, x, y, w, h }));
}

function isDashboardMode(value: unknown): value is DashboardMode {
  return typeof value === "string" && (DASHBOARD_MODES as readonly string[]).includes(value);
}

const stationaryStrategy = () => null;
const findDropTarget: CollisionDetection = (args) =>
  args.pointerCoordinates ? pointerWithin(args) : closestCenter(args);

function isWideWidget(widget: DashboardWidget): boolean {
  return widget.w >= 6 || widget.w === 2;
}

const WidgetContent = React.memo(function WidgetContent({
  kind,
  widget,
}: {
  kind: DashboardWidgetKind;
  widget?: DashboardWidget;
}) {
  const Widget = WIDGET_COMPONENTS[kind] as React.ComponentType<{ widget?: DashboardWidget }>;
  return <Widget widget={widget} />;
});

interface SectionProps {
  widget: DashboardWidget;
  index: number;
  total: number;
  editing: boolean;
  structured: boolean;
  /** Zusatz-Widget neben den sieben Standard-Widgets (läuft in der festen Ansicht als eigene Reihe). */
  extra: boolean;
  /** Erstes Zusatz-Widget: bekommt in der dreispaltigen Breite die freie Fläche unter den Stream-Infos. */
  extraFirst: boolean;
  saving: boolean;
  dragging: boolean;
  isDropTarget: boolean;
  activeWidgetTitle?: string;
  canRemove: boolean;
  move: (index: number, dir: -1 | 1) => void;
  toggleWidth: (index: number) => void;
  cycleHeight: (index: number) => void;
  remove: (index: number) => void;
}

function SortableWidgetSection({
  widget,
  index,
  total,
  editing,
  structured,
  extra,
  extraFirst,
  saving,
  dragging,
  isDropTarget,
  activeWidgetTitle,
  canRemove,
  move,
  toggleWidth,
  cycleHeight,
  remove,
}: SectionProps): React.JSX.Element {
  const { t } = useI18n();
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, isDragging } = useSortable({
    id: widget.id,
    disabled: { draggable: !editing || saving, droppable: !editing || saving },
    animateLayoutChanges: () => false,
  });
  const title = t(`dashboard.widgets.${widget.kind}`);
  const measureRef = React.useRef<HTMLDivElement>(null);
  const [rowSpan, setRowSpan] = React.useState(0);
  const { collapsed, toggle: toggleCollapsed } = useCollapsedWidget(widget.id);
  // Beim Umordnen (Bearbeitungsmodus) bleibt jede Karte offen, damit man sieht, was man schiebt.
  const isCollapsed = collapsed && !editing;
  const bodyId = `widget-body-${widget.id}`;

  /**
   * Ganze Kopfzeile klickbar (Redesign v3): Klick auf die freie Fläche der Kopfzeile
   * klappt ein/aus; Klicks auf Bedienelemente darin (Buttons, Tabs, Links, Felder)
   * behalten ihre eigene Wirkung. Tastatur/Screenreader nutzen den Umschalter-Button.
   */
  const onHeaderClick = (event: React.MouseEvent<HTMLElement>): void => {
    if (editing) return;
    const target = event.target as HTMLElement;
    const header = target.closest(".dashboard-widget-card > :first-child");
    if (!header || !event.currentTarget.contains(header)) return;
    if (target.closest("button, a, input, select, textarea, label, [role='tab'], [role='switch'], [role='slider']")) return;
    toggleCollapsed();
  };

  React.useLayoutEffect(() => {
    if (structured) return;
    const el = measureRef.current;
    if (!el) return;

    const updateSpan = (): void => {
      const next = Math.ceil(el.getBoundingClientRect().height);
      // ±1 px ist Rundungsrauschen (Teilpixel-Höhen je Engine): ohne Schwelle kann die Reihenspanne
      // zwischen N und N+1 hin- und herspringen und alle Nachbarn mitziehen (Flackern).
      if (next > 0) setRowSpan((prev) => (prev > 0 && Math.abs(next - prev) <= 1 ? prev : next));
    };

    updateSpan();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(updateSpan);
    observer.observe(el);
    return () => observer.disconnect();
  }, [structured, editing, widget.w, widget.h, isDropTarget]);

  return (
    <section
      ref={setNodeRef}
      style={!structured && rowSpan > 0 ? { gridRowEnd: `span ${rowSpan}` } : undefined}
      className={cn(
        "dashboard-themed-widget min-w-0 rounded-xl transition-all duration-150",
        isWideWidget(widget) && "dashboard-widget-wide",
        isDragging && "scale-[0.98] opacity-40",
        isDropTarget && "scale-[1.01] bg-primary/5 ring-2 ring-primary outline-2 outline-offset-2 outline-ring",
      )}
      aria-label={title}
      data-widget-theme={widget.kind}
      data-dashboard-widget={widget.id}
      data-grid-y={widget.y}
      data-grid-h={widget.h}
      data-extra={extra || undefined}
      data-extra-first={extraFirst || undefined}
      data-collapsed={isCollapsed || undefined}
      data-drop-target={isDropTarget || undefined}
      onClick={onHeaderClick}
    >
      {!editing ? (
        <button
          type="button"
          className="widget-collapse-toggle"
          aria-expanded={!isCollapsed}
          aria-label={t(isCollapsed ? "dashboard.expandWidget" : "dashboard.collapseWidget", { widget: title })}
          title={t(isCollapsed ? "dashboard.expandWidget" : "dashboard.collapseWidget", { widget: title })}
          onClick={(event) => {
            event.stopPropagation();
            toggleCollapsed();
          }}
        >
          <ChevronDown aria-hidden="true" className="size-4" />
        </button>
      ) : null}
      <div ref={measureRef} className={structured ? "h-full" : "pb-4"} id={bodyId}>
        {editing ? (
          <div className="mb-1.5 flex items-center justify-between gap-1 rounded-lg border border-border bg-secondary/50 px-1.5 py-0.5">
            <div className="flex min-w-0 flex-1 items-center gap-1">
              <Button
                ref={setActivatorNodeRef}
                type="button"
                size="icon"
                variant="ghost"
                className="size-8 shrink-0 cursor-grab touch-none active:cursor-grabbing"
                {...attributes}
                {...listeners}
                disabled={saving}
                aria-label={t("dashboard.dragHandleFor", { widget: title })}
                title={t("dashboard.dragHandle")}
              >
                <GripVertical aria-hidden="true" className="size-4" />
              </Button>
              {/* Sichtbarer Hinweis wie im Prototyp („Zum Neuanordnen ziehen“); die Bedienelemente rechts sind App-Funktionen darüber hinaus. */}
              <span aria-hidden="true" className="min-w-0 truncate text-meta text-muted-foreground">{t("dashboard.dragLabel")}</span>
            </div>
            <div className="flex items-center gap-1">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-7 px-1.5 font-mono text-meta"
                onClick={() => toggleWidth(index)}
                disabled={saving || dragging}
                aria-label={t("dashboard.toggleWidth", { widget: title })}
                title={t("dashboard.toggleWidth", { widget: title })}
              >
                {isWideWidget(widget) ? "2×" : "1×"}
              </Button>
              {RESIZABLE_HEIGHT_WIDGETS.has(widget.kind) ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 px-1.5 font-mono text-meta"
                  onClick={() => cycleHeight(index)}
                  disabled={saving || dragging}
                  aria-label={t("dashboard.cycleHeight", { widget: title })}
                  title={t("dashboard.cycleHeight", { widget: title })}
                >
                  {heightTierFromWidgetHeight(widget.h)}
                </Button>
              ) : null}
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="size-8"
                onClick={() => move(index, -1)}
                disabled={index === 0 || saving || dragging}
                aria-label={t("dashboard.moveLeft")}
              >
                <ArrowLeft aria-hidden="true" className="size-4" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="size-8"
                onClick={() => move(index, 1)}
                disabled={index === total - 1 || saving || dragging}
                aria-label={t("dashboard.moveRight")}
              >
                <ArrowRight aria-hidden="true" className="size-4" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="size-8 text-muted-foreground hover:text-destructive-text"
                onClick={() => remove(index)}
                disabled={!canRemove || saving || dragging}
                aria-label={`${t("common.remove")}: ${title}`}
              >
                <X aria-hidden="true" className="size-4" />
              </Button>
            </div>
          </div>
        ) : null}
        {isDropTarget && activeWidgetTitle ? (
          <div className="mb-1.5 flex items-center gap-1.5 rounded-lg border border-primary/60 bg-primary/15 px-2.5 py-1 text-meta font-semibold text-foreground backdrop-blur-xs">
            <span aria-hidden="true">⇄</span>
            <span>{t("dashboard.swapWith", { widget: activeWidgetTitle })}</span>
          </div>
        ) : null}
        <div className={structured ? "h-full" : undefined} inert={isDragging || undefined}><WidgetContent kind={widget.kind} widget={widget} /></div>
      </div>
    </section>
  );
}

function isKnown(widget: DashboardWidget): boolean {
  return Object.hasOwn(WIDGET_COMPONENTS, widget.kind);
}

function sameLayout(a: DashboardWidget[], b: DashboardWidget[]): boolean {
  return a === b || JSON.stringify(a) === JSON.stringify(b);
}

export default function DashboardPage(): React.JSX.Element {
  const { t } = useI18n();
  const wizard = React.useContext(WizardNavigationContext);
  const stored = useSettingsStore((state) => state.settings?.dashboard.layout);
  const pending = useSettingsStore((state) => state.draft?.dashboard.layout);
  const loadSettings = useSettingsStore((state) => state.load);
  const setDashboardLayout = useSettingsStore((state) => state.setDashboardLayout);
  const saveSettings = useSettingsStore((state) => state.save);
  const loadRecap = useCommunityStore((state) => state.loadRecap);
  const loadSongs = useSongRequestStore((state) => state.load);

  const [editing, setEditing] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const [mode, setMode] = React.useState<DashboardMode>("default");
  // „Widgets verwalten“: das Fenster und die in einer festen Ansicht ausgeblendeten Widgets (Prototyp: gilt bis zum Ansichtswechsel).
  const [managerOpen, setManagerOpen] = React.useState(false);
  const [hiddenKinds, setHiddenKinds] = React.useState<ReadonlySet<DashboardWidgetKind>>(() => new Set());
  const [activeId, setActiveId] = React.useState<UniqueIdentifier | null>(null);
  const [overId, setOverId] = React.useState<UniqueIdentifier | null>(null);
  const editButtonRef = React.useRef<HTMLButtonElement>(null);
  const gridRef = React.useRef<HTMLDivElement>(null);
  const saveButtonRef = React.useRef<HTMLButtonElement>(null);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  React.useEffect(() => {
    if (useSettingsStore.getState().settings === null) void loadSettings();
    void loadRecap();
    void loadSongs();
    let cancelled = false;
    void Promise.resolve(settingsRepo.getAll?.())
      .then((all) => {
        if (!cancelled && all && isDashboardMode(all["dashboard.mode"])) {
          setMode(all["dashboard.mode"]);
        }
      })
      .catch(() => {
        // Lesefehler belässt Modus auf "default" (§06).
      });
    return () => {
      cancelled = true;
    };
  }, [loadSettings, loadRecap, loadSongs]);

  // Einmalige Umstellung auf das Prototyp-Layout: Ein gespeichertes Layout aus der Zeit vor
  // Redesign v3 kennt weder Hype Train noch Stream-Infos noch Session-KPI. Dann wird es durch
  // die sieben Prototyp-Widgets ersetzt und gespeichert (nur ab fünf Widgets, kleine eigene Layouts bleiben) ("Bearbeiten" erlaubt weiter alles).
  const layoutMigrated = React.useRef(false);
  React.useEffect(() => {
    if (layoutMigrated.current || !stored?.length) return;
    layoutMigrated.current = true;
    const isV3 = stored.length < 5 || stored.some((w) => w.kind === "hype-train" || w.kind === "stream-info" || w.kind === "session-kpi");
    if (isV3) return;
    setDashboardLayout(DEFAULT_LAYOUT.map((widget) => ({ ...widget })));
    void saveSettings();
  }, [stored, setDashboardLayout, saveSettings]);

  const persisted = stored?.length ? stored : DEFAULT_LAYOUT;
  const layout = editing && pending?.length ? pending : persisted;
  const layoutChanged = editing && !sameLayout(layout, persisted);
  const known = React.useMemo(() => layout.filter(isKnown), [layout]);
  const displayed = React.useMemo(() => {
    if (editing || mode === "default") return known;
    return modeLayout(mode).filter((widget) => !hiddenKinds.has(widget.kind));
  }, [editing, known, mode, hiddenKinds]);
  // Native grid areas own the prototype views. Die sieben Standard-Widgets behalten ihre festen
  // Bereiche, auch wenn der Nutzer weitere Widgets hinzufügt: Extras laufen als eigene Reihen darunter
  // (data-extra). Nur abweichende Reihenfolge/Breite der Standard-Widgets führt zur Masonry-Anordnung.
  const baseKnown = known.filter((widget) => DEFAULT_KINDS.has(widget.kind));
  const prototypeLayout = !editing && (mode !== "default" || (
    baseKnown.length === DEFAULT_LAYOUT.length && baseKnown.every((widget, index) =>
      widget.kind === DEFAULT_LAYOUT[index]?.kind && widget.w === DEFAULT_LAYOUT[index]?.w)
  )) ? mode : undefined;
  // Reihen wie im Prototyp: die Spalte neben einem breiten Widget schließt bündig mit ihm ab.
  React.useLayoutEffect(() => {
    const grid = gridRef.current;
    if (!grid) return;
    if (prototypeLayout) {
      clearDashboardRowAlignment(grid);
      return;
    }
    if (typeof ResizeObserver === "undefined") return;
    let frame = 0;
    // Sicherung gegen Rückkopplung (Höhen ↔ Ausgleich): mehr als 8 Läufe in 2 s ⇒ Ausgleich bleibt
    // abgeschaltet, bis sich das Layout ändert. Besser leicht ungleiche Spalten als ein flackerndes Dashboard.
    const runs: number[] = [];
    let tripped = false;
    const schedule = (): void => {
      if (tripped) return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const now = performance.now();
        runs.push(now);
        while (runs.length > 0 && now - runs[0]! > 2000) runs.shift();
        if (runs.length > 8) {
          tripped = true;
          clearDashboardRowAlignment(grid);
          console.warn("[dashboard] row alignment disabled: layout kept changing");
          return;
        }
        alignDashboardRows(grid);
      });
    };
    const observer = new ResizeObserver(schedule);
    observer.observe(grid);
    schedule();
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [displayed, editing, prototypeLayout]);

  const visibleIds = React.useMemo(() => displayed.map((widget) => widget.id), [displayed]);
  const dragging = activeId !== null;
  const activeWidget = dragging ? displayed.find((widget) => widget.id === activeId) : undefined;
  const available = ADDABLE_WIDGETS.filter((option) => !layout.some((widget) => widget.kind === option.kind));

  async function selectMode(next: DashboardMode): Promise<void> {
    const prev = mode;
    setMode(next);
    setHiddenKinds(new Set()); // die Auswahl aus „Widgets verwalten“ gilt nur für die Ansicht, in der sie getroffen wurde
    try {
      await settingsRepo.setMany([["dashboard.mode", next]]);
    } catch {
      setMode(prev);
      toast.error(t("settings.saveFailed"));
    }
  }

  function reorder(from: number, to: number): void {
    if (from === to || from < 0 || to < 0 || from >= known.length || to >= known.length) return;
    const ordered = arrayMove(known, from, to);
    let visibleIndex = 0;
    setDashboardLayout(layout.map((widget) => isKnown(widget) ? (ordered[visibleIndex++] ?? widget) : widget));
  }

  function addWidget(template: DashboardWidget): void {
    if (saving || dragging || layout.some((widget) => widget.kind === template.kind)) return;
    setDashboardLayout([...layout, { ...template, id: crypto.randomUUID() }]);
    if (available.length === 1) requestAnimationFrame(() => saveButtonRef.current?.focus());
  }

  function removeWidget(index: number): void {
    const target = known[index];
    if (!target || saving || dragging || known.length <= 1) return;
    setDashboardLayout(layout.filter((widget) => widget.id !== target.id));
  }

  function toggleWidth(index: number): void {
    const target = known[index];
    if (!target || saving || dragging) return;
    setDashboardLayout(
      layout.map((widget) => (widget.id === target.id ? { ...widget, w: isWideWidget(widget) ? 4 : 8 } : widget)),
    );
  }

  function cycleHeight(index: number): void {
    const target = known[index];
    if (!target || saving || dragging) return;
    const nextHeight = HEIGHT_TIER_TO_H[nextHeightTier(heightTierFromWidgetHeight(target.h))];
    setDashboardLayout(
      layout.map((widget) => (widget.id === target.id ? { ...widget, h: nextHeight } : widget)),
    );
  }

  function resetLayout(): void {
    if (saving || dragging) return;
    setDashboardLayout(DEFAULT_LAYOUT.map((widget) => ({ ...widget })));
  }

  function onDragEnd({ active, over }: DragEndEvent): void {
    setActiveId(null);
    setOverId(null);
    if (!editing || saving || !over) return;
    reorder(visibleIds.indexOf(String(active.id)), visibleIds.indexOf(String(over.id)));
  }

  function exitEditor(): void {
    setEditing(false);
    requestAnimationFrame(() => editButtonRef.current?.focus());
  }

  function cancelEdit(): void {
    const baseline = stored ?? [];
    if (pending && !sameLayout(pending, baseline)) setDashboardLayout(baseline);
    exitEditor();
  }

  async function saveLayout(): Promise<void> {
    setSaving(true);
    const ok = await saveSettings();
    setSaving(false);
    if (ok) {
      exitEditor();
      toast.success(t("dashboard.layoutSaved"));
    } else {
      toast.error(t("settings.saveFailed"));
    }
  }

  /**
   * „Widgets verwalten“. Standard-Ansicht = das gespeicherte persönliche Layout: Der Schalter fügt ein
   * Widget hinzu bzw. entfernt es und speichert sofort (bei Fehler zurückgesetzt). Feste Ansichten haben
   * ein vorgegebenes Layout: dort wird nur aus- und wieder eingeblendet, bis die Ansicht wechselt.
   */
  async function setWidgetVisible(kind: DashboardWidgetKind, visible: boolean): Promise<void> {
    if (saving || editing) return;
    if (mode !== "default") {
      setHiddenKinds((previous) => {
        const next = new Set(previous);
        if (visible) next.delete(kind);
        else next.add(kind);
        return next;
      });
      return;
    }
    const base = persisted;
    const template = ADDABLE_WIDGETS.find((candidate) => candidate.kind === kind);
    let nextLayout = base;
    if (visible) {
      if (template && !base.some((widget) => widget.kind === kind)) nextLayout = [...base, { ...template, id: crypto.randomUUID() }];
    } else {
      nextLayout = base.filter((widget) => widget.kind !== kind);
    }
    if (nextLayout === base || !nextLayout.some(isKnown)) return;
    setDashboardLayout(nextLayout);
    setSaving(true);
    const ok = await saveSettings();
    setSaving(false);
    if (!ok) {
      setDashboardLayout(stored ?? []);
      toast.error(t("dashboard.manager.saveFailed"));
    }
  }

  const shownKinds = new Set(displayed.map((widget) => widget.kind));
  const viewKinds = mode === "default" ? null : new Set(MODE_SLOTS[mode].map(([kind]) => kind));
  const managerItems: WidgetManagerItem[] = WIDGET_MANAGER_ORDER.map(({ kind, tier }) => {
    const on = shownKinds.has(kind);
    let disabledReason: string | undefined;
    if (viewKinds && !viewKinds.has(kind)) disabledReason = t("dashboard.manager.notInView");
    else if (on && shownKinds.size <= 1) disabledReason = t("dashboard.manager.lastOne");
    return disabledReason === undefined ? { kind, tier, on } : { kind, tier, on, disabledReason };
  });

  function widgetName(id: UniqueIdentifier): string {
    const widget = known.find((candidate) => candidate.id === id);
    return widget ? t(`dashboard.widgets.${widget.kind}`) : t("dashboard.dragHandle");
  }

  return (
    <>
      <CockpitHeader
        mode={mode}
        onModeChange={(next) => void selectMode(next)}
        editing={editing}
        saving={saving}
        dragging={dragging}
        editDisabled={pending === undefined}
        onStartEdit={() => setEditing(true)}
        onManageWidgets={() => setManagerOpen(true)}
        editButtonRef={editButtonRef}
        availableWidgets={available}
        onAddWidget={(option) => {
          const template = ADDABLE_WIDGETS.find((candidate) => candidate.kind === option.kind);
          if (template) addWidget(template);
        }}
        onSaveLayout={() => void saveLayout()}
        saveDisabled={!layoutChanged || saving || dragging}
        saveButtonRef={saveButtonRef}
        onCancelEdit={cancelEdit}
        onResetLayout={resetLayout}
      />

      <WidgetManagerPanel
        open={managerOpen && !editing}
        onOpenChange={setManagerOpen}
        items={managerItems}
        onToggle={(kind, next) => void setWidgetVisible(kind, next)}
        {...(mode !== "default" ? { footnote: t("dashboard.manager.viewNote") } : {})}
      />

      {wizard?.status === "deferred" ? (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-card px-4 py-3">
          <p className="text-label">{t("dashboard.setupPaused")}</p>
          <Link to="/wizard" className={buttonVariants("outline", "sm")}>
            <Settings2 aria-hidden="true" className="size-4" />{t("wizard.resume")}
          </Link>
        </div>
      ) : null}

      <DndContext
        sensors={sensors}
        collisionDetection={findDropTarget}
        onDragStart={({ active }) => {
          setActiveId(active.id);
          setOverId(active.id);
        }}
        onDragOver={({ over }) => setOverId(over?.id ?? null)}
        onDragEnd={onDragEnd}
        onDragCancel={() => {
          setActiveId(null);
          setOverId(null);
        }}
        accessibility={{
          screenReaderInstructions: { draggable: t("dashboard.dragInstructions") },
          announcements: {
            onDragStart: ({ active }) => t("dashboard.dragStarted", { widget: widgetName(active.id) }),
            onDragOver: ({ over }) => over ? t("dashboard.dragTarget", { widget: widgetName(over.id) }) : undefined,
            onDragEnd: ({ over }) => t(over ? "dashboard.dragDropped" : "dashboard.dragCancelled"),
            onDragCancel: () => t("dashboard.dragCancelled"),
          },
        }}
      >
        <div className="dashboard-widget-area">
          <SortableContext items={visibleIds} strategy={stationaryStrategy}>
            <div ref={gridRef} className="dashboard-grid" data-dashboard-layout={prototypeLayout}>
              {displayed.map((widget, index) => (
                <SortableWidgetSection
                  key={widget.id}
                  widget={widget}
                  index={index}
                  total={displayed.length}
                  editing={editing}
                  structured={prototypeLayout !== undefined}
                  extra={mode === "default" && !DEFAULT_KINDS.has(widget.kind)}
                  extraFirst={mode === "default" && !DEFAULT_KINDS.has(widget.kind) && displayed.findIndex((w) => !DEFAULT_KINDS.has(w.kind)) === index}
                  saving={saving}
                  dragging={dragging}
                  isDropTarget={overId === widget.id && activeId !== null && activeId !== widget.id}
                  activeWidgetTitle={activeWidget ? t(`dashboard.widgets.${activeWidget.kind}`) : undefined}
                  canRemove={known.length > 1}
                  move={(from, direction) => reorder(from, from + direction)}
                  toggleWidth={toggleWidth}
                  cycleHeight={cycleHeight}
                  remove={removeWidget}
                />
              ))}
            </div>
          </SortableContext>
        </div>
        {createPortal(
          <DragOverlay adjustScale={false} dropAnimation={null} transition="none" style={{ pointerEvents: "none" }} zIndex={60}>
            {activeWidget ? (
              <div aria-hidden="true" data-dashboard-drag-preview className="flex flex-col gap-2 rounded-xl border-2 border-primary bg-card/80 p-3 text-card-foreground shadow-card backdrop-blur-md">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <GripVertical className="size-4 shrink-0 text-primary" />
                    <span className="min-w-0 break-words text-label font-semibold">{t(`dashboard.widgets.${activeWidget.kind}`)}</span>
                  </div>
                  <span className="rounded bg-primary/15 px-1.5 py-0.5 font-mono text-meta text-foreground">
                    {isWideWidget(activeWidget) ? "2×" : "1×"} · {heightTierFromWidgetHeight(activeWidget.h)}
                  </span>
                </div>
                <div className="max-h-40 overflow-hidden opacity-75 pointer-events-none">
                  <WidgetContent kind={activeWidget.kind} widget={activeWidget} />
                </div>
              </div>
            ) : null}
          </DragOverlay>,
          document.body,
        )}
      </DndContext>
    </>
  );
}
