/**
 * Dialog (§08): Titel, Fokusführung, Escape-Verhalten und scrollbar erreichbare
 * Inhalte. Iconbuttons haben zugängliche Namen.
 */

import * as React from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { useI18n } from "@/i18n";
import { cn } from "@/lib/utils";

export const Dialog = DialogPrimitive.Root;

const DialogPortal = DialogPrimitive.Portal;

const DialogOverlay = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Overlay>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Overlay>
>(function DialogOverlay({ className, ...props }, ref) {
  return (
    <DialogPrimitive.Overlay
      ref={ref}
      className={cn("fixed inset-0 z-50 bg-black/50 backdrop-blur-[2px]", className)}
      {...props}
    />
  );
});

export const DialogContent = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Content>
>(function DialogContent({ className, children, onOpenAutoFocus, onCloseAutoFocus, ...props }, ref) {
  // Schließen-Label übersetzen statt hartkodiert deutsch (Befund 11.11.).
  // Sicher: jeder Dialog-Verwender rendert innerhalb von <App>, und App hängt
  // unter dem LanguageProvider (main.tsx) — useI18n() wirft nur außerhalb.
  const { t } = useI18n();

  /**
   * Fokus-Rückgabe ohne <DialogTrigger> (Befund 11.11.).
   *
   * Radix' DialogContentModal setzt `onCloseAutoFocus` intern auf
   * `event.preventDefault(); triggerRef.current?.focus()`. Bei kontrolliert
   * geöffneten Dialogen (`open` + `onOpenChange`, kein Trigger — das ist im
   * Projekt der Regelfall, z. B. alle Löschbestätigungen) ist `triggerRef`
   * null. Das `preventDefault()` läuft trotzdem und unterdrückt damit auch die
   * Fokus-Wiederherstellung des FocusScope: der Fokus landete nach dem
   * Schließen auf <body> statt auf dem auslösenden Element (§08).
   *
   * Also: Element merken, das VOR dem Öffnen den Fokus hatte, und beim
   * Schließen selbst zurückgeben.
   */
  const restoreFocusRef = React.useRef<HTMLElement | null>(null);

  const handleOpenAutoFocus = React.useCallback(
    (event: Event) => {
      // VOR dem Aufrufer-Handler: Radix fokussiert erst danach, document
      // zeigt hier also noch auf das auslösende Element.
      restoreFocusRef.current ??= (document.activeElement as HTMLElement | null) ?? null;
      onOpenAutoFocus?.(event);
    },
    [onOpenAutoFocus],
  );

  const handleCloseAutoFocus = React.useCallback(
    (event: Event) => {
      onCloseAutoFocus?.(event);
      // Radix' interne triggerRef-Rückgabe überspringen (null bzw. identisch).
      event.preventDefault();
      const target = restoreFocusRef.current;
      restoreFocusRef.current = null;
      // isConnected: das auslösende Element kann inzwischen ausgehängt sein
      // (Liste neu gerendert) — dann lieber nicht auf einen toten Knoten fokussieren.
      if (target?.isConnected) target.focus();
    },
    [onCloseAutoFocus],
  );

  return (
    <DialogPortal>
      <DialogOverlay />
      <DialogPrimitive.Content
        ref={ref}
        className={cn(
          // Mittig per Layout (inset-0 + m-auto), NICHT per translate(-50%): WebKitGTK rastert ein
          // transformiertes Element auf halber Pixelposition weich — der Dialogtext wurde unscharf.
          "fixed inset-0 z-50 m-auto flex h-fit max-h-[85vh] w-[calc(100%-2rem)] max-w-lg",
          "flex-col gap-3.5 rounded-xl border border-border bg-card p-5 text-card-foreground shadow-card",
          className,
        )}
        onOpenAutoFocus={handleOpenAutoFocus}
        onCloseAutoFocus={handleCloseAutoFocus}
        {...props}
      >
        {children}
        <DialogPrimitive.Close
          className="absolute right-4 top-4 rounded-md p-1 opacity-70 transition-opacity hover:opacity-100"
          aria-label={t("common.close")}
        >
          <X aria-hidden="true" className="size-4" />
        </DialogPrimitive.Close>
      </DialogPrimitive.Content>
    </DialogPortal>
  );
});

export const DialogHeader = React.forwardRef<HTMLDivElement, React.ComponentProps<"div">>(function DialogHeader(
  { className, ...props },
  ref,
) {
  return <div ref={ref} className={cn("flex flex-col gap-1.5 pr-8", className)} {...props} />;
});

export const DialogFooter = React.forwardRef<HTMLDivElement, React.ComponentProps<"div">>(function DialogFooter(
  { className, ...props },
  ref,
) {
  return <div ref={ref} className={cn("flex justify-end gap-2", className)} {...props} />;
});

export const DialogTitle = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Title>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Title>
>(function DialogTitle({ className, ...props }, ref) {
  return <DialogPrimitive.Title ref={ref} className={cn("text-card-title", className)} {...props} />;
});

export const DialogDescription = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Description>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Description>
>(function DialogDescription({ className, ...props }, ref) {
  return (
    <DialogPrimitive.Description ref={ref} className={cn("text-caption text-muted-foreground", className)} {...props} />
  );
});
