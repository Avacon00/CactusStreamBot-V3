import { useEffect, type RefObject } from "react";
import { DEFAULT_APPEARANCE } from "@cactus/contracts";
import { useSettingsStore } from "@/stores/useSettingsStore";

const MAX_LOOK = 2.5;
const LOOK_DISTANCE = 54;
const WINK_DELAY = 650;
const WINK_COOLDOWN = 12_000;
const BLINK_DURATION = 150;

export function useCactusEyes(
  artRef: RefObject<SVGSVGElement | null>,
  trackingAreaRef?: RefObject<HTMLElement | null>,
): void {
  const allowed = useSettingsStore(({ draft, settings }) => {
    const appearance = (draft ?? settings)?.appearance ?? DEFAULT_APPEARANCE;
    return appearance.cactusMotion && !appearance.reducedMotion;
  });

  useEffect(() => {
    const illustration = artRef.current;
    const trackingArea = trackingAreaRef?.current;
    if (!allowed || !illustration || !trackingArea || !window.matchMedia) return;

    const art = illustration;
    const area = trackingArea;
    const pupils = art.querySelectorAll<SVGElement>(".cactus-pupil");
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    const finePointer = window.matchMedia("(any-pointer: fine)");
    let focused = document.hasFocus();
    let visible = true;
    let active = false;
    let bounds: DOMRect | null = null;
    let pointer: PointerEvent | null = null;
    let frame: number | undefined;
    let blink: number | undefined;
    let blinkEnd: number | undefined;
    let wink: number | undefined;
    let lastWink = -Infinity;

    function invalidateBounds(): void {
      bounds = null;
    }

    function centerEyes(): void {
      if (frame !== undefined) window.cancelAnimationFrame(frame);
      frame = undefined;
      pointer = null;
      pupils.forEach((pupil) => pupil.style.removeProperty("transform"));
    }

    function follow(event: PointerEvent): void {
      if (event.pointerType !== "mouse") return;
      pointer = event;
      if (frame !== undefined) return;
      frame = window.requestAnimationFrame(() => {
        frame = undefined;
        if (!pointer) return;
        bounds ??= art.getBoundingClientRect();
        const x = pointer.clientX - (bounds.left + bounds.width / 2);
        const y = pointer.clientY - (bounds.top + bounds.height / 2);
        const scale = MAX_LOOK / Math.max(LOOK_DISTANCE, Math.hypot(x, y));
        pupils.forEach((pupil) => {
          pupil.style.transform = `translate(${x * scale}px, ${y * scale}px)`;
        });
      });
    }

    function blinkEyes(kind: "both" | "wink"): boolean {
      if (blinkEnd !== undefined) return false;
      art.dataset.cactusBlink = kind;
      blinkEnd = window.setTimeout(() => {
        delete art.dataset.cactusBlink;
        blinkEnd = undefined;
      }, BLINK_DURATION);
      return true;
    }

    function scheduleBlink(): void {
      blink = window.setTimeout(() => {
        blinkEyes("both");
        scheduleBlink();
      }, 7_000 + Math.random() * 5_000);
    }

    function cancelWink(): void {
      window.clearTimeout(wink);
      wink = undefined;
    }

    function hover(event: PointerEvent): void {
      if (event.pointerType !== "mouse" || wink !== undefined) return;
      if (performance.now() - lastWink < WINK_COOLDOWN) return;
      wink = window.setTimeout(() => {
        wink = undefined;
        if (blinkEyes("wink")) lastWink = performance.now();
      }, WINK_DELAY);
    }

    function stop(): void {
      if (!active) return;
      active = false;
      area.removeEventListener("pointerenter", invalidateBounds);
      area.removeEventListener("pointermove", follow);
      area.removeEventListener("pointerleave", centerEyes);
      art.removeEventListener("pointerenter", hover);
      art.removeEventListener("pointerleave", cancelWink);
      window.removeEventListener("scroll", invalidateBounds, true);
      window.removeEventListener("resize", invalidateBounds);
      window.clearTimeout(blink);
      window.clearTimeout(blinkEnd);
      blinkEnd = undefined;
      cancelWink();
      centerEyes();
      invalidateBounds();
      delete art.dataset.cactusBlink;
    }

    function sync(): void {
      if (!focused || document.hidden || !visible || reduced.matches || !finePointer.matches) {
        stop();
        return;
      }
      if (active) return;
      active = true;
      area.addEventListener("pointerenter", invalidateBounds);
      area.addEventListener("pointermove", follow, { passive: true });
      area.addEventListener("pointerleave", centerEyes);
      art.addEventListener("pointerenter", hover);
      art.addEventListener("pointerleave", cancelWink);
      window.addEventListener("scroll", invalidateBounds, { capture: true, passive: true });
      window.addEventListener("resize", invalidateBounds, { passive: true });
      scheduleBlink();
    }

    const onFocus = () => { focused = true; sync(); };
    const onBlur = () => { focused = false; sync(); };
    const observer = typeof IntersectionObserver === "undefined" ? null : new IntersectionObserver(([entry]) => {
      if (!entry) return;
      visible = entry.isIntersecting;
      sync();
    });
    const resizeObserver = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(invalidateBounds);
    observer?.observe(art);
    resizeObserver?.observe(area);
    reduced.addEventListener("change", sync);
    finePointer.addEventListener("change", sync);
    window.addEventListener("focus", onFocus);
    window.addEventListener("blur", onBlur);
    document.addEventListener("visibilitychange", sync);
    sync();

    return () => {
      observer?.disconnect();
      resizeObserver?.disconnect();
      reduced.removeEventListener("change", sync);
      finePointer.removeEventListener("change", sync);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("blur", onBlur);
      document.removeEventListener("visibilitychange", sync);
      stop();
    };
  }, [allowed, artRef, trackingAreaRef]);
}
