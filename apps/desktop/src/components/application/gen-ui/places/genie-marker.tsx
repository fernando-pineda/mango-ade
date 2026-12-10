"use client";

import { useId, useLayoutEffect, useRef, type ReactNode, type Ref } from "react";
import { animate, usePresence, useReducedMotion } from "motion/react";

/*
 * A map card's macOS genie: it opens out of the single point at its foot,
 * where its pin stands, and goes back into it. The board's ticket modal uses
 * the same warp (project-board/ticket-genie-surface.tsx): an SVG displacement
 * field pinches the card's lower rows toward its centre line, a neck at the
 * foot, while the card squashes down into it. It warps the card's real
 * pixels, photo and text included; at rest the filter is off, so the text is
 * crisp and the button behaves as any other.
 *
 * A filter (and a fade) on the card's box cuts its own glass off from the map:
 * a backdrop blur inside reads only what the box has drawn, so it would show
 * the map sharp until the filter came off and then blur at once. With
 * `backdropBlur`, the blur is drawn by a layer beside the box instead, moved
 * with it and clipped to the funnel the warp makes, until the card is at rest
 * and its own glass takes over.
 */

// A steep tanh across the width pulls both sides to the centre; a cubic mask
// keeps the top broad while the bottom narrows to the neck.
const FIELD_STOPS = Array.from({ length: 33 }, (_, i) => {
  const x = i / 32;
  const red = 127.5 * (1 + Math.tanh((x - 0.5) * 16) / Math.tanh(8));
  return `<stop offset="${x}" stop-color="rgb(${red},128,128)"/>`;
}).join("");
const CURVE_STOPS = Array.from({ length: 33 }, (_, i) => {
  const y = i / 32;
  return `<stop offset="${y}" stop-color="white" stop-opacity="${y ** 3}"/>`;
}).join("");
const WARP_MAP = `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200" viewBox="0 0 200 200" preserveAspectRatio="none">
<defs>
  <linearGradient id="field">${FIELD_STOPS}</linearGradient>
  <linearGradient id="curve" x1="0" y1="0" x2="0" y2="1">${CURVE_STOPS}</linearGradient>
  <mask id="bend"><rect width="200" height="200" fill="url(#curve)"/></mask>
</defs>
<rect width="200" height="200" fill="rgb(128,128,128)"/>
<rect width="200" height="200" fill="url(#field)" mask="url(#bend)"/>
</svg>`)}`;

const smoothStep = (start: number, end: number, value: number) => {
  const t = Math.max(0, Math.min(1, (value - start) / (end - start)));
  return t * t * (3 - 2 * t);
};

/**
 * The warped card's outline as a clip path: each row narrows by the warp's
 * pull there (half the displacement, scaled by the field's cubic mask), with
 * the card's corners rounded and the foot's corners shrinking with the neck.
 */
function funnelPath(width: number, height: number, displacement: number, radius: number) {
  const inset = (v: number) => Math.min(0.5 * displacement * v ** 3, width / 2 - 1);
  const r = Math.min(radius, width / 2, height / 2);
  const foot = inset(1);
  const footR = Math.min(r, (width - 2 * foot) / 2);
  const rows = 16;
  const right: string[] = [];
  const left: string[] = [];
  for (let i = 0; i <= rows; i++) {
    const y = r + ((height - footR - r) * i) / rows;
    const v = y / height;
    right.push(`L ${(width - inset(v)).toFixed(2)} ${y.toFixed(2)}`);
    left.unshift(`L ${inset(v).toFixed(2)} ${y.toFixed(2)}`);
  }
  return [
    `M ${r} 0`,
    `L ${width - r} 0`,
    `Q ${width} 0 ${width} ${r}`,
    ...right,
    `Q ${width - foot} ${height} ${width - foot - footR} ${height}`,
    `L ${foot + footR} ${height}`,
    `Q ${foot} ${height} ${foot} ${height - footR}`,
    ...left,
    `Q 0 0 ${r} 0`,
    "Z",
  ].join(" ");
}

/** Opening: out of the point, settling long and gently. Closing: a soft ease in and out, a little quicker. */
const OPEN = { duration: 0.82, ease: [0.25, 0.8, 0.3, 1] as const };
const CLOSE = { duration: 0.66, ease: [0.45, 0, 0.4, 1] as const };

export function GenieMarker({
  delay = 0,
  backdropBlur,
  radius = 16,
  className,
  children,
  ref,
}: {
  /** Seconds before it opens, for a staggered set. */
  delay?: number;
  /** The card's own backdrop blur (px), carried through the warp. */
  backdropBlur?: number;
  /** The card's corner radius (px), for the blur's outline. */
  radius?: number;
  className?: string;
  children: ReactNode;
  /** AnimatePresence's popLayout measures the exiting card through this. */
  ref?: Ref<HTMLDivElement>;
}) {
  const id = `place-genie-${useId().replaceAll(":", "")}`;
  const [isPresent, safeToRemove] = usePresence();
  const reduceMotion = useReducedMotion();
  const surfaceRef = useRef<HTMLDivElement>(null);
  const glassRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<SVGFEImageElement>(null);
  const displacementRef = useRef<SVGFEDisplacementMapElement>(null);
  const blurRef = useRef<SVGFEGaussianBlurElement>(null);
  // 1: gone into the point; 0: the card as it is. Starts gone, so it opens.
  const progressRef = useRef(1);

  useLayoutEffect(() => {
    const surface = surfaceRef.current;
    const displacement = displacementRef.current;
    const glass = glassRef.current;
    if (!surface || !displacement) return;
    if (glass) glass.style.display = "none";
    if (reduceMotion) {
      surface.style.filter = "none";
      surface.style.transform = "none";
      surface.style.opacity = isPresent ? "1" : "0";
      progressRef.current = isPresent ? 0 : 1;
      if (!isPresent) safeToRemove?.();
      return;
    }
    // Fit the field to the card's own pixels (layout size, untouched by the transform).
    const width = surface.offsetWidth;
    const height = surface.offsetHeight;
    mapRef.current?.setAttribute("width", String(width));
    mapRef.current?.setAttribute("height", String(height));
    surface.style.filter = `url("#${id}")`;
    surface.style.willChange = "transform, opacity";
    if (glass) glass.style.display = "block";

    const deform = (progress: number) => {
      progressRef.current = progress;
      // The foot pinches first, then the card follows it down into the point,
      // narrowing as it goes; the last of it fades and softens.
      // Each beat overlaps the next, so the bend flows rather than steps.
      const neck = smoothStep(0, 0.7, progress);
      const swallow = smoothStep(0.18, 1, progress);
      const narrow = smoothStep(0.4, 1, progress);
      const pull = width * 0.88 * neck;
      const transform = `scale(${1 - narrow * 0.75}, ${Math.max(0.001, 1 - swallow)})`;
      const opacity = String(1 - smoothStep(0.72, 1, progress));
      displacement.setAttribute("scale", String(pull));
      blurRef.current?.setAttribute("stdDeviation", String(1.2 * smoothStep(0.65, 1, progress)));
      surface.style.transform = transform;
      surface.style.opacity = opacity;
      if (glass) {
        glass.style.clipPath = `path("${funnelPath(width, height, pull, radius)}")`;
        glass.style.transform = transform;
        glass.style.opacity = opacity;
      }
    };

    // From wherever it is, so a card that turns back mid-way reverses smoothly.
    deform(progressRef.current);
    const animation = animate(progressRef.current, isPresent ? 0 : 1, {
      ...(isPresent ? OPEN : CLOSE),
      delay: isPresent ? delay : 0,
      onUpdate: deform,
      onComplete: () => {
        surface.style.willChange = "auto";
        if (isPresent) {
          // At rest the card's own glass reads the map again: the layer goes as the filter does.
          surface.style.filter = "none";
          surface.style.transform = "none";
          if (glass) glass.style.display = "none";
        } else {
          safeToRemove?.();
        }
      },
    });
    return () => animation.stop();
  }, [isPresent, safeToRemove, reduceMotion, delay, id, radius]);

  return (
    <div ref={ref} className={className}>
      <svg width="0" height="0" aria-hidden className="pointer-events-none absolute">
        <defs>
          <filter id={id} x="-10%" y="-10%" width="120%" height="120%" colorInterpolationFilters="sRGB">
            <feFlood floodColor="rgb(128,128,128)" result="neutral" />
            <feImage ref={mapRef} href={WARP_MAP} x="0" y="0" width="146" height="160" preserveAspectRatio="none" result="field" />
            <feComposite in="field" in2="neutral" operator="over" result="warp" />
            <feDisplacementMap ref={displacementRef} in="SourceGraphic" in2="warp" scale="0" xChannelSelector="R" yChannelSelector="G" />
            <feGaussianBlur ref={blurRef} stdDeviation="0" />
          </filter>
        </defs>
      </svg>
      <div className="relative">
        {backdropBlur !== undefined && (
          <div
            ref={glassRef}
            aria-hidden
            className="pointer-events-none absolute inset-0 origin-bottom"
            style={{ display: "none", backdropFilter: `blur(${backdropBlur}px)`, WebkitBackdropFilter: `blur(${backdropBlur}px)` }}
          />
        )}
        <div
          ref={surfaceRef}
          className="relative origin-bottom"
          // Gone until the first frame places it; reduced motion shows it at once.
          style={reduceMotion ? undefined : { opacity: 0, transform: "scale(0.2, 0.001)" }}
        >
          {children}
        </div>
      </div>
    </div>
  );
}
