"use client";

import { useEffect, type RefObject } from "react";

/** Pixels the pointer moves before a press becomes a drag (and stops being a click). */
const DRAG_START = 4;
/** How far a flick carries on: the release velocity times this many milliseconds. */
const FLICK_MS = 220;
/** The pointer samples the release velocity is read from. */
const VELOCITY_WINDOW_MS = 100;

/**
 * Press and drag with a mouse to scroll a sideways track, the way a finger
 * swipes it: the track follows the pointer, a flick carries on, and the
 * release settles on the nearest snap point (or anywhere, when the track
 * doesn't snap). Touch and pens keep the browser's own scrolling, and wheels
 * and trackpads are untouched.
 *
 * `paged` moves at most one item a drag, for a photo gallery: past a sixth of
 * the width, or with a flick, it turns to the next photo, else it springs back.
 *
 * A drag swallows the click that follows it, so the card under the pointer
 * isn't picked by accident.
 */
export function useDragScroll(
  ref: RefObject<HTMLElement | null>,
  { paged = false, enabled = true }: { paged?: boolean; enabled?: boolean } = {},
) {
  useEffect(() => {
    const el = ref.current;
    if (!el || !enabled) return;

    let pointerId = -1;
    let startX = 0;
    let startScroll = 0;
    let dragging = false;
    let swallowClick = false;
    let snaps = false;
    let samples: { x: number; t: number }[] = [];
    let settleTimer = 0;
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

    const scrollable = () => el.scrollWidth - el.clientWidth > 1;
    const setGrabCursor = () => {
      el.style.cursor = scrollable() ? "grab" : "";
    };
    setGrabCursor();
    const resize = new ResizeObserver(setGrabCursor);
    resize.observe(el);

    /** Every scroll position that puts an item at the track's start edge, ascending. */
    const stops = () => {
      const style = getComputedStyle(el);
      const rtl = style.direction === "rtl";
      const pad = parseFloat(style.scrollPaddingInlineStart) || 0;
      const box = el.getBoundingClientRect();
      const max = el.scrollWidth - el.clientWidth;
      // scrollLeft runs from 0 to -max in right-to-left layouts.
      const clamp = (v: number) => (rtl ? Math.min(0, Math.max(-max, v)) : Math.max(0, Math.min(max, v)));
      const out = Array.from(el.children, (child) => {
        const r = child.getBoundingClientRect();
        return Math.round(clamp(el.scrollLeft + (rtl ? r.right - (box.right - pad) : r.left - (box.left + pad))));
      });
      return [...new Set(out)].sort((a, b) => a - b);
    };
    const nearest = (list: number[], to: number) =>
      list.reduce((best, v, i) => (Math.abs(v - to) < Math.abs(list[best]! - to) ? i : best), 0);

    const settle = () => {
      window.clearTimeout(settleTimer);
      el.style.scrollSnapType = "";
      el.style.scrollBehavior = "";
    };

    const onPointerDown = (e: PointerEvent) => {
      if (e.pointerType !== "mouse" || e.button !== 0 || !scrollable()) return;
      pointerId = e.pointerId;
      startX = e.clientX;
      startScroll = el.scrollLeft;
      samples = [{ x: e.clientX, t: e.timeStamp }];
    };

    const onPointerMove = (e: PointerEvent) => {
      if (e.pointerId !== pointerId) return;
      const dx = e.clientX - startX;
      if (!dragging) {
        if (Math.abs(dx) < DRAG_START) return;
        dragging = true;
        settle();
        snaps = getComputedStyle(el).scrollSnapType !== "none";
        // Snapping off while the track follows the pointer, or every frame
        // would be pulled back to the nearest photo.
        el.style.scrollSnapType = "none";
        el.style.scrollBehavior = "auto";
        el.style.cursor = "grabbing";
        el.style.userSelect = "none";
        el.setPointerCapture(pointerId);
        window.getSelection()?.removeAllRanges();
      }
      el.scrollLeft = startScroll - dx;
      samples.push({ x: e.clientX, t: e.timeStamp });
      while (samples.length > 2 && e.timeStamp - samples[0]!.t > VELOCITY_WINDOW_MS) samples.shift();
    };

    const onPointerUp = (e: PointerEvent) => {
      if (e.pointerId !== pointerId) return;
      pointerId = -1;
      if (!dragging) return;
      dragging = false;
      el.style.userSelect = "";
      setGrabCursor();
      if (el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId);
      swallowClick = true;
      window.setTimeout(() => (swallowClick = false), 0);

      const first = samples[0]!;
      const last = samples[samples.length - 1]!;
      const dt = last.t - first.t;
      // Pointer px per ms; the track moves the other way.
      const velocity = dt > 0 && e.timeStamp - last.t < VELOCITY_WINDOW_MS ? (last.x - first.x) / dt : 0;
      const projected = el.scrollLeft - velocity * FLICK_MS;

      let target = projected;
      if (paged) {
        const list = stops();
        const from = nearest(list, startScroll);
        const moved = el.scrollLeft - startScroll;
        const turn = Math.abs(moved) > el.clientWidth / 6 || Math.abs(velocity) > 0.3;
        const dir = Math.sign(Math.abs(velocity) > 0.3 ? -velocity : moved);
        target = list[Math.max(0, Math.min(list.length - 1, from + (turn ? dir : 0)))]!;
      } else if (snaps) {
        const list = stops();
        target = list[nearest(list, projected)]!;
      }

      el.scrollTo({ left: target, behavior: reduceMotion.matches ? "auto" : "smooth" });
      // Snapping back on once the glide has landed on a snap point, so it
      // doesn't jump.
      el.addEventListener("scrollend", settle, { once: true });
      settleTimer = window.setTimeout(settle, 700);
    };

    const onClick = (e: MouseEvent) => {
      if (!swallowClick) return;
      e.preventDefault();
      e.stopPropagation();
    };

    el.addEventListener("pointerdown", onPointerDown);
    el.addEventListener("pointermove", onPointerMove);
    el.addEventListener("pointerup", onPointerUp);
    el.addEventListener("pointercancel", onPointerUp);
    el.addEventListener("click", onClick, true);
    return () => {
      resize.disconnect();
      window.clearTimeout(settleTimer);
      el.removeEventListener("pointerdown", onPointerDown);
      el.removeEventListener("pointermove", onPointerMove);
      el.removeEventListener("pointerup", onPointerUp);
      el.removeEventListener("pointercancel", onPointerUp);
      el.removeEventListener("click", onClick, true);
      el.removeEventListener("scrollend", settle);
      el.style.cursor = "";
      el.style.scrollSnapType = "";
      el.style.scrollBehavior = "";
      el.style.userSelect = "";
    };
  }, [ref, paged, enabled]);
}
