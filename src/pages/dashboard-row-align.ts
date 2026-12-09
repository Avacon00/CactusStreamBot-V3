/**
 * Zeilen-Ausgleich für das Masonry-Raster des Dashboards (Redesign v3).
 *
 * Im Prototyp schließt die Spalte neben einem breiten Widget (z. B. Chat) bündig mit ihm ab:
 * Standard = Aktivität + Hype Train so hoch wie der Chat, Moderation = Aktivität so hoch wie
 * der Chat, und erst danach beginnt die nächste Reihe. Das Masonry-Raster würde sonst die
 * nächsten schmalen Widgets in die kürzere Spalte schieben.
 *
 * Vorgehen: Für jedes breite Widget werden die schmalen Widgets gesucht, die laut Layout
 * (y/h) in denselben Zeilen beginnen; das unterste davon ist das letzte daneben. Endet es
 * früher, bekommt seine Karte eine Mindesthöhe bis zur Unterkante des breiten Widgets; endet
 * es später, bekommt die Karte des breiten Widgets die Mindesthöhe. Die eigenen Höhen der
 * Widgets (ResizeObserver in DashboardPage) übernehmen danach die neuen Zeilen-Spannen.
 */

const CARD = ".dashboard-widget-card";
const MARK = "rowAlign";

type Box = { section: HTMLElement; card: HTMLElement; left: number; right: number; top: number; bottom: number; y: number; h: number };

function boxes(grid: HTMLElement): Box[] {
  const origin = grid.getBoundingClientRect();
  const result: Box[] = [];
  for (const section of grid.querySelectorAll<HTMLElement>(":scope > [data-dashboard-widget]")) {
    if (section.dataset.collapsed) continue;
    const card = section.querySelector<HTMLElement>(CARD);
    if (!card) continue;
    const rect = card.getBoundingClientRect();
    result.push({
      section,
      card,
      left: rect.left - origin.left,
      right: rect.right - origin.left,
      top: rect.top - origin.top,
      bottom: rect.bottom - origin.top,
      y: Number(section.dataset.gridY ?? NaN),
      h: Number(section.dataset.gridH ?? NaN),
    });
  }
  return result;
}

/** Release measured constraints before native grid layout or a new measurement. */
export function clearDashboardRowAlignment(grid: HTMLElement): void {
  for (const card of grid.querySelectorAll<HTMLElement>(`${CARD}[data-row-align]`)) {
    card.style.minHeight = "";
    delete card.dataset[MARK];
  }
}

/** Setzt frühere Ausgleichshöhen zurück und gleicht die Reihen neu aus. */
export function alignDashboardRows(grid: HTMLElement): void {
  clearDashboardRowAlignment(grid);
  const all = boxes(grid);
  for (const wide of all) {
    if (!wide.section.classList.contains("dashboard-widget-wide")) continue;
    if (!Number.isFinite(wide.y) || !Number.isFinite(wide.h)) continue;
    // Daneben steht, was laut Layout (y/h im 12er-Raster) in denselben Zeilen beginnt.
    const beside = all.filter(
      (other) =>
        other !== wide &&
        !other.section.classList.contains("dashboard-widget-wide") &&
        // Logical rows are not physical neighbours after a responsive reflow.
        // Below/overlapping cards must never feed their offset back into chat height.
        (other.left >= wide.right - 1 || other.right <= wide.left + 1) &&
        other.top < wide.bottom && other.bottom > wide.top &&
        other.y >= wide.y &&
        other.y < wide.y + wide.h &&
        // wirklich nebeneinander: beginnt auf Höhe des breiten Widgets (nicht in einer Folgereihe)
        other.top >= wide.top - 2 &&
        other.top < wide.bottom - 2,
    );
    if (!beside.length) continue;
    const last = beside.reduce((a, b) => (b.bottom > a.bottom ? b : a));
    const diff = Math.round(wide.bottom - last.bottom);
    const target = diff > 0 ? last : diff < 0 ? wide : null;
    if (!target) continue;
    // +1 px: die Spalte daneben endet nie vor dem breiten Widget, sonst füllt das dichte
    // Raster die nächste Reihe von rechts statt von links auf.
    const height = target.bottom - target.top + Math.abs(diff);
    target.card.style.minHeight = `${target === last ? Math.ceil(height) + 1 : Math.floor(height) - 1}px`;
    target.card.dataset[MARK] = "1";
  }
}
