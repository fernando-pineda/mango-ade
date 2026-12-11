"use client";

import {
  createContext,
  useContext,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  type CSSProperties,
  type ReactNode,
  type Ref,
} from "react";
import { animate, cubicBezier, type AnimationPlaybackControls } from "motion/react";

/*
 * The map's first look, before its places come in: a scan that sweeps the
 * window. A dome of soft light grows out of a point past the window's edge
 * (its bottom left corner as shipped), a faint ring of aurora colour at its
 * front and a haze inside it. Where its front passes, an SVG filter bends the
 * map like a shockwave and parts its colour channels. Sparks inside the dome
 * and flares at the window's edges are there too, off as shipped.
 *
 * The bend is one displacement field: a ring that moves the map along the
 * dome's normal, all the way round (as shipped, a ripple: in and out twice).
 * It is drawn once on a canvas and stretched over the dome's box as the dome
 * grows.
 *
 * Every value lives in `ScanSettings`; `DEFAULT_SCAN` is what ships. A
 * `MapScanProvider` around the widget swaps in other values (the scan lab at
 * /dev/map-scan tunes them live, and can hold any frame).
 */

export type ScanBend = "wave" | "ripple" | "push" | "pull";
export type ScanBlend = "normal" | "screen" | "plus-lighter" | "lighten" | "overlay" | "soft-light" | "color-dodge";
export type ScanSide = "left" | "right" | "top" | "bottom";

/** A colour on the light ring, `at` a share of the way round it. */
export interface ScanStop {
  color: string;
  at: number;
}

/** A flare along one of the window's edges: `color` at the edge, `via` halfway in. */
export interface ScanEdge {
  on: boolean;
  color: string;
  via: string;
  opacity: number;
}

/** What differs between the themes: the haze, the sparks and how the light mixes with the map. */
export interface ScanThemeColors {
  hazeCore: string;
  hazeEdge: string;
  spark: string;
  blend: ScanBlend;
}

export interface ScanSettings {
  /** Off: the places come in right after the map, as before the scan. */
  enabled: boolean;

  /* Timing (seconds, and shares of the scan) */
  /** After the map starts fading in. */
  delay: number;
  duration: number;
  /** Share of the scan by which the pins and cards start coming in. */
  placesAt: number;
  /** The scan's progress over time, as a cubic bezier. */
  ease: [number, number, number, number];

  /* Path, in shares of the window's width (x) and height (y) */
  /** Where the dome grows from (outside 0 to 1 is past the window's edge). */
  originX: number;
  originY: number;
  /** The dome's radii at the start and at the end. */
  startX: number;
  startY: number;
  endX: number;
  endY: number;

  /* Bend */
  /** Px the map moves at the front's strongest. */
  bend: number;
  /** `wave`: in, then out. `ripple`: twice. `push` and `pull`: one way. */
  bendShape: ScanBend;
  /** The front's band, as shares of the dome's radius. */
  bandIn: number;
  bandOut: number;
  /** Px of blur over the window at the effect's peak. */
  blur: number;
  /** Px the red and blue channels part at the peak, and at what angle (deg). */
  split: number;
  splitAngle: number;
  /** Share of the scan where the bend, blur and split are strongest. */
  peak: number;

  /* Light ring */
  ringOpacity: number;
  /** The light band, as shares of the dome's radius, and how soft its edges are. */
  ringIn: number;
  ringOut: number;
  ringSoft: number;
  ringBlur: number;
  /** Degrees the colours turn round the ring (0: white crown leading). */
  ringTurn: number;
  ringStops: ScanStop[];

  /* Dome */
  /** Shares of the scan: fully in by `fadeIn`, fading out from `fadeOut`. */
  fadeIn: number;
  fadeOut: number;
  /** How far out the haze reaches, as a share of the dome's radius. */
  hazeReach: number;
  light: ScanThemeColors;
  dark: ScanThemeColors;

  /* Sparks */
  sparks: number;
  sparkSize: number;
  /** Every seventh spark is this size. */
  sparkBig: number;
  sparkOpacity: number;
  /** The band they scatter in, as shares of the dome's radius. */
  sparkIn: number;
  sparkOut: number;
  /** Degrees of the dome they cover, centred on the way it travels. */
  sparkArc: number;
  /** 0: steady; 1: each spark flickers fully. */
  twinkle: number;

  /* Edge flares */
  edges: Record<ScanSide, ScanEdge>;
  edgeSize: number;
  edgeBlur: number;
  /** Shares of the scan: rising from `edgeIn`, full at `edgeFull`, fading from `edgeOut`. */
  edgeIn: number;
  edgeFull: number;
  edgeOut: number;
}

export const DEFAULT_SCAN: ScanSettings = {
  enabled: true,
  delay: 0.4,
  duration: 2.1,
  placesAt: 0.66,
  ease: [0.27, 0, 0.2, 1],
  originX: -0.05,
  originY: 1.05,
  startX: 0.3,
  startY: 0.38,
  endX: 2.2,
  endY: 2.2,
  bend: 89,
  bendShape: "ripple",
  bandIn: 0.6,
  bandOut: 0.96,
  blur: 0.8,
  split: 4.3,
  splitAngle: 22,
  peak: 0.5,
  ringOpacity: 0.22,
  ringIn: 0.62,
  ringOut: 0.92,
  ringSoft: 0.1,
  ringBlur: 6,
  ringTurn: 0,
  ringStops: [
    { color: "#70C1FF", at: 0 },
    { color: "#FF9F68", at: 0.14 },
    { color: "#FFF4E6", at: 0.26 },
    { color: "#FFFFFF", at: 0.33 },
    { color: "#BFE6FF", at: 0.42 },
    { color: "#6FA8FF", at: 0.52 },
    { color: "#A77BFF", at: 0.64 },
    { color: "#70FFF5", at: 0.8 },
  ],
  fadeIn: 0.16,
  fadeOut: 0.7,
  hazeReach: 0.86,
  light: { hazeCore: "#F4EEFF8C", hazeEdge: "#CEDAFF52", spark: "#7C68E6", blend: "normal" },
  dark: { hazeCore: "#6048B057", hazeEdge: "#4060B838", spark: "#FFFFFF", blend: "screen" },
  sparks: 0,
  sparkSize: 1,
  sparkBig: 3,
  sparkOpacity: 1,
  sparkIn: 0.28,
  sparkOut: 0.62,
  sparkArc: 166,
  twinkle: 0.35,
  edges: {
    left: { on: false, color: "#4CC9FF", via: "#5B6CFF", opacity: 0.7 },
    right: { on: false, color: "#D36BFF", via: "#FF6FAE", opacity: 0.7 },
    top: { on: false, color: "#FFC66B", via: "#FFC66B", opacity: 0.55 },
    bottom: { on: false, color: "#4CC9FF", via: "#A77BFF", opacity: 0.6 },
  },
  edgeSize: 64,
  edgeBlur: 12,
  edgeIn: 0.4,
  edgeFull: 0.62,
  edgeOut: 0.72,
};

/* ----------------------------------------------------------------- tuning */

interface ScanTuning {
  settings: ScanSettings;
  /** A share of the scan's time to hold the window at, instead of playing it. */
  hold: number | null;
  /** The scan's time as it plays (0 to 1), then null once it has gone. */
  onProgress?: (time: number | null) => void;
}

const ScanContext = createContext<ScanTuning | null>(null);

/**
 * Tunes the first-look scan of every places map inside it: `settings` over
 * the shipped ones (top-level keys), `hold` to freeze it at a share of its
 * time, `onProgress` to follow it.
 */
export function MapScanProvider({
  settings,
  hold = null,
  onProgress,
  children,
}: {
  settings: Partial<ScanSettings>;
  hold?: number | null;
  onProgress?: (time: number | null) => void;
  children: ReactNode;
}) {
  const value = useMemo(() => ({ settings: { ...DEFAULT_SCAN, ...settings }, hold, onProgress }), [settings, hold, onProgress]);
  return <ScanContext value={value}>{children}</ScanContext>;
}

/** The scan's settings where this widget is: a provider's, or the shipped ones. */
export function useScanSettings(): ScanSettings {
  return useContext(ScanContext)?.settings ?? DEFAULT_SCAN;
}

/* ------------------------------------------------------------------- math */

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const smooth = (a: number, b: number, v: number) => {
  if (b <= a) return v >= b ? 1 : 0;
  const t = clamp01((v - a) / (b - a));
  return t * t * (3 - 2 * t);
};
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

/** 0 at the scan's ends, 1 at `peak`, smooth either side. */
function swell(s: number, peak: number) {
  const p = Math.min(0.99, Math.max(0.01, peak));
  return s <= p ? Math.sin((Math.PI / 2) * (s / p)) : Math.cos((Math.PI / 2) * ((s - p) / (1 - p)));
}

/** The way the dome travels, in radians on screen (y down); straight up from the window's centre. */
function travel(set: ScanSettings) {
  const dx = 0.5 - set.originX;
  const dy = 0.5 - set.originY;
  return Math.hypot(dx, dy) < 1e-3 ? -Math.PI / 2 : Math.atan2(dy, dx);
}

/* ------------------------------------------------------------------ field */

const FIELD_SIZE = 128;
/** Px the filter reaches past the window on each side, so the parted channels fringe out of sight. */
const FRINGE = 12;

const fields = new Map<string, string>();
/** Red and green carry the push along x and y (grey is still), across the band in `shape`. */
function scanField(shape: ScanBend, bandIn: number, bandOut: number) {
  const key = `${shape}|${bandIn}|${bandOut}`;
  const hit = fields.get(key);
  if (hit !== undefined) return hit;
  const canvas = document.createElement("canvas");
  canvas.width = FIELD_SIZE;
  canvas.height = FIELD_SIZE;
  const ctx = canvas.getContext("2d");
  if (!ctx) return "";
  const span = Math.max(0.01, bandOut - bandIn);
  const image = ctx.createImageData(FIELD_SIZE, FIELD_SIZE);
  for (let j = 0; j < FIELD_SIZE; j++) {
    for (let i = 0; i < FIELD_SIZE; i++) {
      const dx = ((i + 0.5) / FIELD_SIZE) * 2 - 1;
      const dy = ((j + 0.5) / FIELD_SIZE) * 2 - 1;
      const r = Math.hypot(dx, dy);
      const t = (r - bandIn) / span;
      let push = 0;
      if (t > 0 && t < 1 && r > 0) {
        const hump = Math.sin(Math.PI * t);
        if (shape === "wave") push = -Math.sin(2 * Math.PI * t) * hump;
        else if (shape === "ripple") push = -Math.sin(4 * Math.PI * t) * hump;
        else push = (shape === "push" ? 1 : -1) * hump * hump;
      }
      const o = (j * FIELD_SIZE + i) * 4;
      image.data[o] = push ? Math.round(127.5 + 127 * push * (dx / r)) : 128;
      image.data[o + 1] = push ? Math.round(127.5 + 127 * push * (dy / r)) : 128;
      image.data[o + 2] = 128;
      image.data[o + 3] = 255;
    }
  }
  ctx.putImageData(image, 0, 0);
  const url = canvas.toDataURL("image/png");
  fields.set(key, url);
  return url;
}

/* ------------------------------------------------------------------- draw */

export interface MapScanRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface MapScanHandle {
  /**
   * Sweeps the window at `rect` (px in `target`'s box, which is the scan's
   * own box too), bending `target`. Resolves once the scan has gone.
   */
  run: (target: HTMLElement, rect: MapScanRect) => Promise<void>;
  /** Ends a scan at once, filter and light gone. */
  stop: () => void;
}

interface Parts {
  filter: SVGFilterElement;
  field: SVGFEImageElement;
  displacement: SVGFEDisplacementMapElement;
  blur: SVGFEGaussianBlurElement;
  red: SVGFEOffsetElement;
  blue: SVGFEOffsetElement;
  frame: HTMLDivElement;
  dome: HTMLDivElement;
  edges: (HTMLDivElement | null)[];
  sparks: (HTMLSpanElement | null)[];
}

/** Points the filter and the light at the window; false where there is no field to bend with. */
function place(parts: Parts, target: HTMLElement, { x, y, w, h }: MapScanRect, set: ScanSettings, id: string) {
  const href = scanField(set.bendShape, set.bandIn, set.bandOut);
  if (!href) return false;
  parts.filter.setAttribute("x", String(x - FRINGE));
  parts.filter.setAttribute("y", String(y - FRINGE));
  parts.filter.setAttribute("width", String(w + 2 * FRINGE));
  parts.filter.setAttribute("height", String(h + 2 * FRINGE));
  parts.field.setAttribute("href", href);
  Object.assign(parts.frame.style, { left: `${x}px`, top: `${y}px`, width: `${w}px`, height: `${h}px`, display: "block" });
  target.style.filter = `url("#${id}")`;
  return true;
}

/** The window at `s`, the scan's eased progress. */
function draw(parts: Parts, { x, y, w, h }: MapScanRect, set: ScanSettings, s: number) {
  const e = smooth(0, 1, s);
  const rx = Math.max(1, lerp(set.startX * w, set.endX * w, e));
  const ry = Math.max(1, lerp(set.startY * h, set.endY * h, e));
  const left = set.originX * w - rx;
  const top = set.originY * h - ry;
  parts.field.setAttribute("x", String(x + left));
  parts.field.setAttribute("y", String(y + top));
  parts.field.setAttribute("width", String(2 * rx));
  parts.field.setAttribute("height", String(2 * ry));

  const k = swell(s, set.peak);
  parts.displacement.setAttribute("scale", String(set.bend * k));
  parts.blur.setAttribute("stdDeviation", String(set.blur * k));
  const angle = (set.splitAngle * Math.PI) / 180;
  const sx = set.split * k * Math.cos(angle);
  const sy = set.split * k * Math.sin(angle);
  parts.red.setAttribute("dx", String(-sx));
  parts.red.setAttribute("dy", String(-sy));
  parts.blue.setAttribute("dx", String(sx));
  parts.blue.setAttribute("dy", String(sy));

  const theme = document.documentElement.classList.contains("dark") ? set.dark : set.light;
  parts.frame.style.setProperty("--scan-haze-core", theme.hazeCore);
  parts.frame.style.setProperty("--scan-haze-edge", theme.hazeEdge);
  parts.frame.style.setProperty("--scan-spark", theme.spark);
  Object.assign(parts.dome.style, {
    left: `${left}px`,
    top: `${top}px`,
    width: `${2 * rx}px`,
    height: `${2 * ry}px`,
    opacity: String(smooth(0, set.fadeIn, s) * (1 - smooth(set.fadeOut, 1, s))),
    mixBlendMode: theme.blend,
  });
  const flare = String(smooth(set.edgeIn, set.edgeFull, s) * (1 - smooth(set.edgeOut, 1, s)));
  for (const edge of parts.edges) {
    if (!edge) continue;
    edge.style.opacity = flare;
    edge.style.mixBlendMode = theme.blend;
  }
  if (set.twinkle > 0) {
    parts.sparks.forEach((spark, i) => {
      if (!spark) return;
      const base = Number(spark.dataset.opacity ?? 1);
      const flicker = 0.5 + 0.5 * Math.sin(2 * Math.PI * (s * 7 + ((i * 0.381966) % 1)));
      spark.style.opacity = String(base * (1 - set.twinkle * flicker));
    });
  }
}

function clear(parts: Parts, target: HTMLElement) {
  target.style.filter = "";
  parts.frame.style.display = "none";
}

/** Sparks scattered (R2, so the same every time) over the band, across the arc facing the way the dome travels. */
function sparkLayout(set: ScanSettings) {
  const heading = travel(set);
  const arc = (set.sparkArc * Math.PI) / 180;
  return Array.from({ length: Math.max(0, Math.round(set.sparks)) }, (_, i) => {
    const a = heading + arc * (((0.5 + i * 0.7548777) % 1) - 0.5);
    const r = set.sparkIn + (set.sparkOut - set.sparkIn) * Math.sqrt((0.5 + i * 0.5698403) % 1);
    return {
      x: 0.5 + 0.5 * r * Math.cos(a),
      y: 0.5 + 0.5 * r * Math.sin(a),
      // Whole pixels look best: finer sizes snap to slivers.
      size: i % 7 === 0 ? set.sparkBig : set.sparkSize,
      opacity: (0.45 + 0.55 * ((i * 0.618034) % 1)) * set.sparkOpacity,
    };
  });
}

const EDGE_BOX: Record<ScanSide, { place: CSSProperties; to: string; size: "width" | "height" }> = {
  left: { place: { top: 0, bottom: 0, left: 0 }, to: "to right", size: "width" },
  right: { place: { top: 0, bottom: 0, right: 0 }, to: "to left", size: "width" },
  top: { place: { left: 0, right: 0, top: 0 }, to: "to bottom", size: "height" },
  bottom: { place: { left: 0, right: 0, bottom: 0 }, to: "to top", size: "height" },
};
const SIDES: ScanSide[] = ["left", "right", "top", "bottom"];

const pct = (share: number) => `${(share * 100).toFixed(2)}%`;
const tint = (color: string, alpha: number) => `color-mix(in srgb, ${color} ${(clamp01(alpha) * 100).toFixed(1)}%, transparent)`;

/* -------------------------------------------------------------- component */

export function MapScan({ ref }: { ref?: Ref<MapScanHandle> }) {
  const id = `map-scan-${useId().replaceAll(":", "")}`;
  const tuning = useContext(ScanContext);
  const set = tuning?.settings ?? DEFAULT_SCAN;
  const hold = tuning?.hold ?? null;
  const latest = useRef({ set, hold, onProgress: tuning?.onProgress });
  useLayoutEffect(() => {
    latest.current = { set, hold, onProgress: tuning?.onProgress };
  });

  const filterRef = useRef<SVGFilterElement>(null);
  const fieldRef = useRef<SVGFEImageElement>(null);
  const displacementRef = useRef<SVGFEDisplacementMapElement>(null);
  const blurRef = useRef<SVGFEGaussianBlurElement>(null);
  const redRef = useRef<SVGFEOffsetElement>(null);
  const blueRef = useRef<SVGFEOffsetElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const domeRef = useRef<HTMLDivElement>(null);
  const edgeRefs = useRef<(HTMLDivElement | null)[]>([]);
  const sparkRefs = useRef<(HTMLSpanElement | null)[]>([]);
  /** The last window the scan ran over, so a held frame can be drawn there again. */
  const last = useRef<{ target: HTMLElement; rect: MapScanRect } | null>(null);
  const running = useRef<{ controls: AnimationPlaybackControls; finish: () => void } | null>(null);
  const held = useRef(false);

  const parts = (): Parts | null => {
    const [filter, field, displacement, blur, red, blue, frame, dome] = [
      filterRef.current,
      fieldRef.current,
      displacementRef.current,
      blurRef.current,
      redRef.current,
      blueRef.current,
      frameRef.current,
      domeRef.current,
    ];
    if (!filter || !field || !displacement || !blur || !red || !blue || !frame || !dome) return null;
    return { filter, field, displacement, blur, red, blue, frame, dome, edges: edgeRefs.current, sparks: sparkRefs.current };
  };

  useImperativeHandle(
    ref,
    () => ({
      stop: () => {
        const run = running.current;
        if (!run) return;
        run.controls.stop();
        run.finish();
      },
      run: (target, rect) =>
        new Promise<void>((resolve) => {
          running.current?.controls.stop();
          running.current?.finish();
          last.current = { target, rect };
          const p = parts();
          const { set, hold, onProgress } = latest.current;
          if (!p || rect.w < 1 || rect.h < 1 || !set.enabled || !place(p, target, rect, set, id)) return resolve();
          if (hold !== null) {
            held.current = true;
            draw(p, rect, set, cubicBezier(...set.ease)(hold));
            return resolve();
          }
          const ease = cubicBezier(...set.ease);
          draw(p, rect, set, 0);
          const finish = () => {
            clear(p, target);
            running.current = null;
            latest.current.onProgress?.(null);
            resolve();
          };
          // Linear time, eased here, so a listener can follow the clock.
          const controls = animate(0, 1, {
            duration: set.duration,
            ease: "linear",
            onUpdate: (t) => {
              draw(p, rect, latest.current.set, ease(t));
              latest.current.onProgress?.(t);
            },
            onComplete: finish,
          });
          onProgress?.(0);
          running.current = { controls, finish };
        }),
    }),
    [id],
  );

  // A held frame: drawn over the last window, again whenever a value changes.
  useEffect(() => {
    const p = parts();
    const run = last.current;
    if (!p || !run) return;
    if (hold === null) {
      if (held.current) {
        held.current = false;
        clear(p, run.target);
      }
      return;
    }
    if (running.current) {
      running.current.controls.stop();
      running.current.finish();
    }
    if (!set.enabled || !place(p, run.target, run.rect, set, id)) return;
    held.current = true;
    draw(p, run.rect, set, cubicBezier(...set.ease)(hold));
  }, [hold, set, id]);

  useEffect(() => () => running.current?.controls.stop(), []);

  const sparks = useMemo(() => sparkLayout(set), [set]);
  const stops = [...set.ringStops].sort((a, b) => a.at - b.at);
  // The crown leads: the colours turn with the way the dome travels.
  const from = 225 + (travel(set) * 180) / Math.PI + 90 + set.ringTurn;
  const band = `radial-gradient(closest-side, transparent ${pct(set.ringIn)}, #000 ${pct(set.ringIn + set.ringSoft)}, #000 ${pct(set.ringOut - set.ringSoft)}, transparent ${pct(set.ringOut)})`;

  return (
    <>
      <svg width="0" height="0" aria-hidden className="pointer-events-none absolute">
        <defs>
          <filter
            ref={filterRef}
            id={id}
            filterUnits="userSpaceOnUse"
            primitiveUnits="userSpaceOnUse"
            colorInterpolationFilters="sRGB"
          >
            <feFlood floodColor="rgb(128,128,128)" result="still" />
            <feImage ref={fieldRef} preserveAspectRatio="none" result="ring" />
            <feComposite in="ring" in2="still" operator="over" result="field" />
            <feDisplacementMap
              ref={displacementRef}
              in="SourceGraphic"
              in2="field"
              scale="0"
              xChannelSelector="R"
              yChannelSelector="G"
            />
            <feGaussianBlur ref={blurRef} stdDeviation="0" result="bent" />
            {/* The channels part: red one way, blue the other, green stays. */}
            <feColorMatrix in="bent" type="matrix" values="1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0" />
            <feOffset ref={redRef} dx="0" dy="0" result="red" />
            <feColorMatrix in="bent" type="matrix" values="0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0" result="green" />
            <feColorMatrix in="bent" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0" />
            <feOffset ref={blueRef} dx="0" dy="0" result="blue" />
            <feComposite in="red" in2="green" operator="arithmetic" k2="1" k3="1" result="redGreen" />
            <feComposite in="redGreen" in2="blue" operator="arithmetic" k2="1" k3="1" />
          </filter>
        </defs>
      </svg>

      <div ref={frameRef} aria-hidden className="pointer-events-none absolute overflow-hidden" style={{ display: "none" }}>
        {/* The dome: a ring of aurora light around a haze with sparks in it. */}
        <div ref={domeRef} className="absolute" style={{ opacity: 0 }}>
          <div
            className="absolute inset-0"
            style={{
              background: `radial-gradient(closest-side, var(--scan-haze-core), var(--scan-haze-edge) ${pct(set.hazeReach * 0.816)}, transparent ${pct(set.hazeReach)})`,
            }}
          />
          <div
            className="absolute inset-0"
            style={{
              background: `conic-gradient(from ${from.toFixed(1)}deg, ${stops.map((stop) => `${stop.color} ${pct(stop.at)}`).join(", ")})`,
              mask: band,
              WebkitMask: band,
              filter: `blur(${set.ringBlur}px)`,
              opacity: set.ringOpacity,
            }}
          />
          {sparks.map((spark, i) => (
            <span
              key={i}
              ref={(el) => {
                sparkRefs.current[i] = el;
              }}
              data-opacity={spark.opacity}
              className="absolute rounded-full"
              style={{
                left: pct(spark.x),
                top: pct(spark.y),
                width: spark.size,
                height: spark.size,
                opacity: spark.opacity,
                background: "var(--scan-spark)",
              }}
            />
          ))}
        </div>
        {/* The window's edges flare as the front leaves. */}
        {SIDES.map((side, i) => {
          const edge = set.edges[side];
          const box = EDGE_BOX[side];
          return edge.on ? (
            <div
              key={side}
              ref={(el) => {
                edgeRefs.current[i] = el;
              }}
              className="absolute"
              style={{
                ...box.place,
                [box.size]: set.edgeSize,
                background: `linear-gradient(${box.to}, ${tint(edge.color, edge.opacity)}, ${tint(edge.via, edge.opacity * 0.36)} 50%, transparent)`,
                filter: `blur(${set.edgeBlur}px)`,
                opacity: 0,
              }}
            />
          ) : null;
        })}
      </div>
    </>
  );
}
