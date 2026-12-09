import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { DEFAULT_APPEARANCE } from "@cactus/contracts";
import cursorArt from "@/assets/cactus-cursor.svg";
import { CursorShake, CURSOR_SHAKE_TURNS } from "@/lib/cursor-shake";
import { useSettingsStore } from "@/stores/useSettingsStore";

// Same hotspot as the CSS cursor, measured from the image's upper left.
const HOTSPOT = 2;
const STOP_DELAY = 170;
const RETURN_DURATION = 220; // Matches the transform transition in index.css.

export function CactusCursor(): React.JSX.Element | null {
  const enabled = useSettingsStore((state) =>
    (state.draft ?? state.settings)?.appearance.cactusCursor ?? DEFAULT_APPEARANCE.cactusCursor,
  );
  const reducedMotion = useSettingsStore((state) =>
    (state.draft ?? state.settings)?.appearance.reducedMotion ?? false,
  );
  const locatorRef = useRef<HTMLSpanElement>(null);
  const imageRef = useRef<HTMLImageElement>(null);

  useEffect(() => {
    const root = document.documentElement;
    root.toggleAttribute("data-cactus-cursor", enabled);
    return () => root.removeAttribute("data-cactus-cursor");
  }, [enabled]);

  useEffect(() => {
    const locator = locatorRef.current;
    const image = imageRef.current;
    if (!enabled || reducedMotion || !locator || !image || !window.matchMedia) return;

    const overlay = locator;
    const art = image;
    const detector = new CursorShake();
    const systemMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const finePointer = window.matchMedia("(any-pointer: fine)");
    let covered: Element | null = null;
    let latest: PointerEvent | null = null;
    let frame: number | undefined;
    let shrinkTimer: number | undefined;
    let restoreTimer: number | undefined;
    let scale = 1;

    function revealNativeCursor(): void {
      covered?.removeAttribute("data-cactus-cursor-covered");
      covered = null;
      overlay.removeAttribute("data-cactus-cursor-visible");
    }

    function reset(): void {
      window.clearTimeout(shrinkTimer);
      window.clearTimeout(restoreTimer);
      if (frame !== undefined) window.cancelAnimationFrame(frame);
      frame = undefined;
      latest = null;
      scale = 1;
      art.style.transform = "";
      detector.reset();
      revealNativeCursor();
    }

    function shrink(): void {
      scale = 1;
      art.style.transform = "scale(1)";
      restoreTimer = window.setTimeout(reset, RETURN_DURATION);
    }

    function draw(): void {
      frame = undefined;
      if (!latest) return;
      if (latest.target !== covered) {
        // Restore the last element before reading the new one's inherited cursor.
        covered?.removeAttribute("data-cactus-cursor-covered");
        const target = latest.target;
        const standard = getComputedStyle(document.documentElement).cursor;
        const signature = standard.slice(0, standard.lastIndexOf(","));
        if (!(target instanceof Element) || !standard.startsWith("url(") ||
            !getComputedStyle(target).cursor.startsWith(signature) ||
            !art.complete || art.naturalWidth === 0) {
          reset();
          return;
        }
        covered = target;
        covered.setAttribute("data-cactus-cursor-covered", "");
      }
      overlay.style.transform = `translate3d(${latest.clientX - HOTSPOT}px, ${latest.clientY - HOTSPOT}px, 0)`;
      overlay.setAttribute("data-cactus-cursor-visible", "");
      art.style.transform = `scale(${scale})`;
    }

    function move(event: PointerEvent): void {
      if (systemMotion.matches || !finePointer.matches || event.pointerType !== "mouse") return;
      if (event.buttons !== 0) {
        reset();
        return;
      }
      const turns = detector.move(event.clientX, event.timeStamp);
      if (turns >= CURSOR_SHAKE_TURNS) {
        scale = Math.min(3, 1.5 + (turns - CURSOR_SHAKE_TURNS) * 0.3);
        window.clearTimeout(shrinkTimer);
        window.clearTimeout(restoreTimer);
        shrinkTimer = window.setTimeout(shrink, STOP_DELAY);
      }
      if (scale === 1 && covered === null) return;
      latest = event;
      if (frame === undefined) frame = window.requestAnimationFrame(draw);
    }

    window.addEventListener("pointermove", move, { capture: true, passive: true });
    window.addEventListener("pointerdown", reset, true);
    window.addEventListener("blur", reset);
    document.documentElement.addEventListener("pointerleave", reset);
    document.addEventListener("visibilitychange", reset);
    systemMotion.addEventListener("change", reset);
    finePointer.addEventListener("change", reset);
    return () => {
      window.removeEventListener("pointermove", move, true);
      window.removeEventListener("pointerdown", reset, true);
      window.removeEventListener("blur", reset);
      document.documentElement.removeEventListener("pointerleave", reset);
      document.removeEventListener("visibilitychange", reset);
      systemMotion.removeEventListener("change", reset);
      finePointer.removeEventListener("change", reset);
      reset();
    };
  }, [enabled, reducedMotion]);

  if (!enabled || reducedMotion || typeof document === "undefined") return null;
  return createPortal(
    <span ref={locatorRef} className="cactus-cursor-locator" aria-hidden="true">
      <img ref={imageRef} src={cursorArt} width={32} height={32} alt="" draggable={false} />
    </span>,
    document.body,
  );
}
