/**
 * UnsavedChangesGuard (§06, Briefing md:176 / Welle 13): die Dialog-Hälfte des
 * Navigations-Guards. Die Entscheidung steckt komplett in `use-navigation-guard`,
 * diese Komponente verbindet sie nur mit dem bereits bestehenden
 * `UnsavedChangesDialog` (Speichern / Verwerfen / Abbrechen).
 *
 * Einsatzort: Root-Layout-Route in `src/App.tsx`. Von dort aus
 * - bleibt sie für jede Route gemountet (ein Blocker, der beim Seitenwechsel
 *   selbst verschwinden würde, könnte die Navigation nicht aufhalten), und
 * - hat sie Router-Kontext — `useBlocker` verlangt ihn (Data-Router).
 *
 * Die Komponente rendert nichts, solange keine Navigation blockiert ist.
 */

import { UnsavedChangesDialog } from "@/components/ui/confirm-dialog";
import { useUnsavedChangesGuard } from "@/hooks/use-navigation-guard";

export function UnsavedChangesGuard(): React.JSX.Element {
  const guard = useUnsavedChangesGuard();
  return (
    <UnsavedChangesDialog
      open={guard.open}
      onOpenChange={guard.onOpenChange}
      onSave={guard.onSave}
      onDiscard={guard.onDiscard}
      onError={guard.onError}
      description={guard.description}
    />
  );
}
