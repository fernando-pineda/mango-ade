"use client";

import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type Ref,
  type RefObject,
  type WheelEvent as ReactWheelEvent,
} from "react";
import { createPortal } from "react-dom";
import {
  AnimatePresence,
  animate,
  motion,
  useMotionValue,
  useReducedMotion,
  useTransform,
  type Variants,
} from "motion/react";
import { RiAddLine, RiCollapseDiagonalFill, RiExpandDiagonalFill, RiInformationLine, RiSubtractLine } from "@remixicon/react";
import type { LngLatLike, Map as MapLibreMap } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { Focusable } from "react-aria-components";
import { Tooltip, TooltipTrigger } from "@/components/base/tooltip/tooltip";
import { cx } from "@/utils/cx";
import { GenieMarker } from "./genie-marker";
import { GlassIconButton, GlassIconButtonGroup } from "./glass-icon-button";
import { MapScan, useScanSettings, type MapScanHandle } from "./map-scan";
import { PLACES_MAP_ATTRIBUTION, placesMapStyle, placesRouteData } from "./places-map-style";
import { PIN_HEIGHT, PlacePin, type PlaceBase } from "./place-ui";
import type { PlacePanelSlot } from "./place-panel";

/**
 * Gen UI places: the engine under every map answer card (restaurants,
 * hotels, cinemas...). A map of places, their pins, and a column of cards
 * for the ones in view; dragging the map brings new cards in. The expand
 * button (or any title) opens the detail view: the map grows to fill the
 * stage, the pins and cards fade, and a panel slides in from the right.
 * Collapsing plays the same transition backwards.
 *
 * One map serves both views. It always spans the whole stage, and the chat
 * card is a clipped window onto it, moved with the thread's scroll, so
 * expanding only grows the clip: no canvas resize, no tiles loading mid-way.
 *
 * In the detail view the panel's close button hides it and lets the cards
 * spread over the whole map; a card or pin brings it back. Escape closes the
 * panel first, then the detail view.
 *
 * A vertical supplies its places and how to draw them: `renderCard` for the
 * column and map cards, `pin` for the callouts, `renderPanel` for the detail
 * panel (built on PlaceDetailPanel). The engine owns the map, the motion and
 * which places get a card or a pin.
 */

export type PlacesLayout = "rows" | "tiles";

export type PlaceCardVariant = "row" | "tile" | "marker";

/**
 * Drives the card from outside, for a guided tour or a tutorial: everything
 * a person can do with the pointer, called from code.
 */
export interface GenUiPlacesControl {
  /**
   * Opens the detail view on a place, as its card's title does; in the
   * detail view, shows it in the panel. Returns false, doing nothing, while
   * the map is still loading, mid-transition, or for a place not in `places`.
   */
  open: (id: string) => boolean;
  /** Closes the detail view back into the card, as the minimise button does. False, doing nothing, unless the detail view is open and at rest. */
  close: () => boolean;
  /** The MapLibre map, once it exists: pan it with `panBy` and the cards follow as they would a drag. */
  map: () => MapLibreMap | null;
}

export interface GenUiPlacesProps<P extends PlaceBase> {
  places: P[];
  /** The places the answer frames when it first appears. */
  initialIds: string[];
  /** `rows`: 295px cards with labelled actions. `tiles`: 146px cards with icon actions. */
  layout?: PlacesLayout;
  /** The card's accessible name: "Restaurants on a map". */
  label: string;
  /**
   * A place's card: `row` (295×124) and `tile` (146×192) in the chat's
   * column, `marker` (146×160, no actions) on the detail map. `onOpen` opens
   * the place in the detail view. The marker card sits inside the engine's
   * own button, so it must hold nothing interactive.
   */
  renderCard: (place: P, variant: PlaceCardVariant, onOpen: (id: string) => void) => ReactNode;
  /** The text in a place's pin, and its accessible name. */
  pin: (place: P) => { text: ReactNode; label: string };
  /** Pin width: 43 holds a rating; prices and times need more. */
  pinWidth?: number;
  /** The detail panel for a place, given its bookmark state and close handler. */
  renderPanel: (place: P, slot: PlacePanelSlot) => ReactNode;
  /** An itinerary: place ids in visiting order, joined on the map by a dashed line. */
  route?: string[];
  /** How far the map may pan: [[west, south], [east, north]]. Central London by default. */
  maxBounds?: [[number, number], [number, number]];
  /** The element the detail view fills. It must be `relative overflow-hidden`. */
  stageRef: RefObject<HTMLElement | null>;
  /** The scrolling thread the card sits in; the map window is clipped to it. */
  viewportRef?: RefObject<HTMLElement | null>;
  /** Fires as the detail view opens (true) and closes (false). */
  onExpandedChange?: (expanded: boolean) => void;
  /** Drives the card from code: open a place, close the map, reach the map itself. */
  controlRef?: Ref<GenUiPlacesControl | null>;
  /** Holds the reveal while false; the map loads behind it, ready to show. */
  show?: boolean;
  /**
   * `false` skips the reveal, for a page that shows several answers at once:
   * no scan, and the pins and cards are in place as soon as the map has drawn.
   */
  intro?: boolean;
  /** Space kept clear of place cards at the foot of the detail view, for a floating composer. */
  detailBottomInset?: number;
  className?: string;
}

/* ---------------------------------------------------------------- geometry */

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

const ZERO: Rect = { x: 0, y: 0, w: 0, h: 0 };
const CARD_HEIGHT = 387;
/**
 * Below this stage width (a phone) the widget goes compact: the card is
 * taller, the cards run along a strip at the foot of the window instead of
 * a column, and the detail panel is a bottom sheet.
 */
const COMPACT_BELOW = 640;
const CARD_HEIGHT_COMPACT = 460;
/** The compact strip: one row of tile cards (146 x 192). */
const STRIP_HEIGHT = 192;
/** The sheet's resting heights: half the stage, or all of it bar the minimise button. */
const sheetStops = (H: number) => ({ peek: Math.round(H * 0.52), full: Math.max(Math.round(H * 0.52), H - 72) });
/** The detail panel (439) plus its 12px inset: the map area left of it is the free area. */
const PANEL_SPACE = 451;
const COLUMN_WIDTH: Record<PlacesLayout, number> = { rows: 295, tiles: 146 };
const WINDOW_RADIUS = 24;
const STAGE_EASE = [0.32, 0.72, 0, 1] as const;
const DETAIL_CARD = { w: 146, h: 160 };

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

function intersect(a: Rect, b: Rect): Rect {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const r = Math.min(a.x + a.w, b.x + b.w);
  const bottom = Math.min(a.y + a.h, b.y + b.h);
  return { x, y, w: Math.max(0, r - x), h: Math.max(0, bottom - y) };
}

interface Frame {
  left: number;
  top: number;
  /** On-screen px per CSS px: below 1 inside a scaled preview. */
  scale: number;
  w: number;
  h: number;
}

/** The stage's padding box on screen, and how much a CSS `scale` or transform shrinks it. */
function stageFrame(stage: HTMLElement): Frame {
  const box = stage.getBoundingClientRect();
  const scale = stage.offsetWidth > 0 ? box.width / stage.offsetWidth : 1;
  return {
    left: box.left + stage.clientLeft * scale,
    top: box.top + stage.clientTop * scale,
    scale,
    w: stage.clientWidth,
    h: stage.clientHeight,
  };
}

/** An element's box in the stage's own CSS px, the map's coordinates. */
function relativeRect(el: Element, to: Frame): Rect {
  const r = el.getBoundingClientRect();
  return { x: (r.left - to.left) / to.scale, y: (r.top - to.top) / to.scale, w: r.width / to.scale, h: r.height / to.scale };
}

function overlaps(a: Rect, b: Rect, gap = 0) {
  return a.x < b.x + b.w + gap && b.x < a.x + a.w + gap && a.y < b.y + b.h + gap && b.y < a.y + a.h + gap;
}

function pinRect(pt: { x: number; y: number }, w: number): Rect {
  return { x: pt.x - w / 2, y: pt.y - PIN_HEIGHT, w, h: PIN_HEIGHT };
}

const LONDON: [[number, number], [number, number]] = [
  [-0.34, 51.43],
  [0.06, 51.6],
];

function sameSet<T>(a: Set<T>, b: Set<T>) {
  return a.size === b.size && [...a].every((v) => b.has(v));
}

/* ------------------------------------------------------------------ motion */

/** Pins and cards: blur in from 90%. The filter ends at `none`, since even
 *  blur(0) would make each card a backdrop root and stop its glass blur. */
const BLUR_IN: Variants = {
  hidden: { opacity: 0, scale: 0.9, filter: "blur(8px)" },
  shown: (delay: number = 0) => ({
    opacity: 1,
    scale: 1,
    filter: "blur(0px)",
    transition: { duration: 0.5, ease: [0.25, 0.1, 0.25, 1], delay },
    transitionEnd: { filter: "none" },
  }),
  gone: { opacity: 0, scale: 0.94, filter: "blur(6px)", transition: { duration: 0.22, ease: [0.4, 0, 1, 1] } },
};

/* ------------------------------------------------------------------- slots */

// The vertical's render props are called from these, not inline: the
// handlers they receive read refs, and React's compiler won't let a render
// pass those into a function call, only into props.

function CardSlot<P extends PlaceBase>({
  render,
  place,
  variant,
  onOpen,
}: {
  render: GenUiPlacesProps<P>["renderCard"];
  place: P;
  variant: PlaceCardVariant;
  onOpen: (id: string) => void;
}) {
  return render(place, variant, onOpen);
}

function PinSlot<P extends PlaceBase>({
  pin,
  place,
  width,
  onPress,
}: {
  pin: GenUiPlacesProps<P>["pin"];
  place: P;
  width: number;
  onPress: () => void;
}) {
  return <PlacePin {...pin(place)} width={width} onPress={onPress} />;
}

function PanelSlot<P extends PlaceBase>({
  render,
  place,
  slot,
}: {
  render: GenUiPlacesProps<P>["renderPanel"];
  place: P;
  slot: PlacePanelSlot;
}) {
  return render(place, slot);
}

/* ------------------------------------------------------------------- theme */

function useDocumentTheme(): "light" | "dark" {
  const [theme, setTheme] = useState<"light" | "dark">("light");
  useEffect(() => {
    const root = document.documentElement;
    const read = () => setTheme(root.classList.contains("dark") ? "dark" : "light");
    read();
    const observer = new MutationObserver(read);
    observer.observe(root, { attributes: true, attributeFilter: ["class"] });
    return () => observer.disconnect();
  }, []);
  return theme;
}

/* ------------------------------------------------------------------ widget */

type Mode = "chat" | "detail";
type Phase = "idle" | "expanding" | "collapsing";
type MarkerKind = "pin" | "card";

export function GenUiPlaces<P extends PlaceBase>({
  places,
  initialIds,
  layout = "rows",
  label,
  renderCard,
  pin,
  pinWidth = 43,
  renderPanel,
  maxBounds = LONDON,
  route,
  stageRef,
  viewportRef,
  onExpandedChange,
  controlRef,
  show = true,
  intro = true,
  detailBottomInset = 0,
  className,
}: GenUiPlacesProps<P>) {
  const reduceMotion = useReducedMotion();
  const theme = useDocumentTheme();
  const byId = useMemo(() => new Map(places.map((r) => [r.id, r])), [places]);
  // The itinerary's stops as [lng, lat]; a string key keeps the effects below quiet between renders.
  const routeKey = (route ?? []).join("|");
  const routeCoords = useMemo(
    () =>
      routeKey
        .split("|")
        .map((id) => byId.get(id))
        .filter((r): r is P => Boolean(r))
        .map((r): [number, number] => [r.lng, r.lat]),
    [routeKey, byId],
  );
  const routeRef = useRef(routeCoords);
  useLayoutEffect(() => {
    routeRef.current = routeCoords;
  });
  const columnWidth = COLUMN_WIDTH[layout];

  const placeholderRef = useRef<HTMLDivElement>(null);
  const mapElRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const markerEls = useRef(new Map<string, HTMLDivElement>());
  const listRef = useRef<string[]>([]);
  const detailRef = useRef<Map<string, MarkerKind>>(new Map());

  const [stage, setStage] = useState<HTMLElement | null>(null);
  const [stageSize, setStageSize] = useState({ w: 0, h: 0 });
  const [home, setHome] = useState<Rect>(ZERO);
  const compact = stageSize.w > 0 && stageSize.w < COMPACT_BELOW;
  const compactRef = useRef(compact);
  useLayoutEffect(() => {
    compactRef.current = compact;
  });
  /** The bottom sheet's height (compact detail view), whether it's at its full stop, and its handle's drag. */
  const sheetH = useMotionValue(0);
  const [sheetFull, setSheetFull] = useState(false);
  const panned = useRef(false);
  const panFrom = useRef(0);
  const [ready, setReady] = useState(false);
  const [revealed, setRevealed] = useState(false);
  /** Without the intro: the first pins and cards mount in place, later ones blur in as usual. */
  const [quiet, setQuiet] = useState(!intro);
  const scanRef = useRef<MapScanHandle>(null);
  // Its timing, read when the reveal starts (a MapScanProvider may tune it).
  const scanSettings = useScanSettings();
  const scanSettingsRef = useRef(scanSettings);
  useLayoutEffect(() => {
    scanSettingsRef.current = scanSettings;
  });
  /** Whether the full map's zoom buttons have reached a limit. */
  const [zoomEdge, setZoomEdge] = useState<"min" | "max" | null>(null);
  const [mode, setMode] = useState<Mode>("chat");
  const [phase, setPhase] = useState<Phase>("idle");
  const [panelOpen, setPanelOpenState] = useState(false);
  const panelOpenRef = useRef(false);
  const [savedIds, setSavedIds] = useState<Set<string>>(new Set());
  /** Inside a scaled preview the glass drops its refraction (see GlassIconButton). */
  const [scaled, setScaled] = useState(false);
  const [selectedId, setSelectedId] = useState(initialIds[0] ?? places[0]?.id);
  const [listIds, setListIds] = useState<string[]>([]);
  const [detailMarkers, setDetailMarkers] = useState<Map<string, MarkerKind>>(new Map());
  /** Chat view: the pins that show, the higher-ranked one winning where two would overlap. */
  const [chatPins, setChatPins] = useState<Set<string>>(new Set());
  const chatPinsRef = useRef<Set<string>>(new Set());
  const [creditOpen, setCreditOpen] = useState(false);
  /** Entrance delay per place, for the 0.1s stagger. */
  const [delays, setDelays] = useState<Record<string, number>>({});

  // Live geometry, read by motion transforms. `geom` is the chat window: the
  // map's translation (its scroll offset since anchoring) and the clip, in
  // the map's own coordinates.
  const homeRef = useRef<Rect>(ZERO);
  const stageSizeRef = useRef({ w: 0, h: 0 });
  const geom = useRef({ tx: 0, ty: 0, clip: ZERO });
  const modeRef = useRef<Mode>("chat");
  const phaseRef = useRef<Phase>("idle");
  const chatCamera = useRef<{ center: LngLatLike; zoom: number } | null>(null);

  const progress = useMotionValue(0);
  const tick = useMotionValue(0);
  const layerOpacity = useMotionValue(0);
  const layerBlur = useMotionValue(6);

  /* -------------------------------------------------------- transforms */

  const tx = useTransform(() => (tick.get(), lerp(geom.current.tx, 0, progress.get())));
  const ty = useTransform(() => (tick.get(), lerp(geom.current.ty, 0, progress.get())));
  const clipPath = useTransform(() => {
    tick.get();
    const p = progress.get();
    const { w: W, h: H } = stageSizeRef.current;
    const c = geom.current.clip;
    const x = lerp(c.x, 0, p);
    const y = lerp(c.y, 0, p);
    const w = lerp(c.w, W, p);
    const h = lerp(c.h, H, p);
    const r = lerp(WINDOW_RADIUS, 0, p);
    return `inset(${y}px ${Math.max(0, W - x - w)}px ${Math.max(0, H - y - h)}px ${x}px round ${r}px)`;
  });
  const layerFilter = useTransform(layerBlur, (b) => (b > 0.01 ? `blur(${b}px)` : "none"));
  // The expand button rides the window's corner and grows into the 36px
  // minimise button at 18,18 of the stage.
  const buttonLeft = useTransform(() => (tick.get(), lerp(homeRef.current.x + 8, 18, progress.get())));
  const buttonTop = useTransform(() => (tick.get(), lerp(homeRef.current.y + 8, 18, progress.get())));
  const buttonSize = useTransform(progress, [0, 1], [32, 36]);
  const iconSize = useTransform(progress, [0, 1], [18, 20.25]);
  const creditLeft = useTransform(() => (tick.get(), lerp(homeRef.current.x + 8, 12, progress.get())));
  const creditTop = useTransform(() => {
    tick.get();
    const { h: H } = stageSizeRef.current;
    const homeRect = homeRef.current;
    return lerp(homeRect.y + homeRect.h - 8 - 20, H - 12 - 20, progress.get());
  });

  /* ---------------------------------------------------------- markers */

  const placeMarker = useCallback(
    (id: string, el: HTMLDivElement) => {
      const map = mapRef.current;
      const r = byId.get(id);
      if (!map || !r) return;
      const pt = map.project([r.lng, r.lat]);
      el.style.transform = `translate3d(${pt.x}px, ${pt.y}px, 0)`;
    },
    [byId],
  );

  const placeMarkers = useCallback(() => {
    markerEls.current.forEach((el, id) => placeMarker(id, el));
  }, [placeMarker]);

  const markerRef = useCallback(
    (id: string) => (el: HTMLDivElement | null) => {
      if (el) {
        markerEls.current.set(id, el);
        placeMarker(id, el);
      } else {
        markerEls.current.delete(id);
      }
    },
    [placeMarker],
  );

  /** Places inside the chat window, left of the card column. `margin` > 0 shrinks the box (to enter), < 0 grows it (to stay). */
  const inWindow = useCallback(
    (r: P, margin: number) => {
      const map = mapRef.current;
      if (!map) return false;
      const pt = map.project([r.lng, r.lat]);
      const box = homeRef.current;
      // Compact: the whole width, above the strip. Otherwise left of the column.
      const right = compactRef.current ? box.x + box.w : box.x + box.w - 8 - columnWidth - 12;
      const bottom = compactRef.current ? box.y + box.h - 8 - STRIP_HEIGHT - 8 : box.y + box.h;
      return (
        pt.x >= box.x + margin &&
        pt.x <= right - margin &&
        pt.y >= box.y + PIN_HEIGHT + margin &&
        pt.y <= bottom - margin
      );
    },
    [columnWidth],
  );

  const setList = useCallback((next: string[]) => {
    listRef.current = next;
    setListIds(next);
  }, []);

  /** Keeps the card column in step with the window: new places enter at the top. */
  const syncList = useCallback(
    (stagger: number) => {
      const prev = listRef.current;
      const kept = prev.filter((id) => {
        const r = byId.get(id);
        return r ? inWindow(r, -16) : false;
      });
      const added = places.filter((r) => !prev.includes(r.id) && inWindow(r, 8)).map((r) => r.id);
      if (added.length === 0 && kept.length === prev.length) return;
      setDelays((d) => {
        const next = { ...d };
        added.forEach((id, i) => (next[id] = i * stagger));
        // First reveal: the remaining pins follow the cards, half as far apart.
        if (prev.length === 0) {
          places
            .filter((r) => !added.includes(r.id))
            .forEach((r, i) => (next[r.id] = (added.length + i / 2) * stagger));
        }
        return next;
      });
      setList(prev.length === 0 ? added : [...added, ...kept]);
    },
    [byId, inWindow, places, setList],
  );

  /** Chat view: one pin per spot. Only zoom changes the overlaps, so this runs as the map settles. */
  const cullChatPins = useCallback(() => {
    const map = mapRef.current;
    if (!map) return;
    const placed: Rect[] = [];
    const next = new Set<string>();
    for (const r of places) {
      const rect = pinRect(map.project([r.lng, r.lat]), pinWidth);
      if (placed.some((p) => overlaps(p, rect, 2))) continue;
      placed.push(rect);
      next.add(r.id);
    }
    const prev = chatPinsRef.current;
    if (sameSet(prev, next)) return;
    chatPinsRef.current = next;
    if (prev.size > 0) {
      const added = [...next].filter((id) => !prev.has(id));
      setDelays((d) => {
        const n = { ...d };
        added.forEach((id) => (n[id] = 0));
        return n;
      });
    }
    setChatPins(next);
  }, [places, pinWidth]);

  /**
   * Detail view: a card where one fits, a pin otherwise. Markers already on
   * the map keep their kind wherever a drag takes them, past the edge, under
   * the panel or the composer, so nothing blinks out as the map settles; only
   * a zoom that crowds two cards turns the lower-ranked one back into a pin.
   * A new card needs a spot wholly inside the free area.
   */
  const layoutDetail = useCallback(() => {
    const map = mapRef.current;
    if (!map) return;
    const { w: W, h: H } = stageSizeRef.current;
    // With the panel closed the whole map is free. Compact, the panel is a
    // sheet across the foot of the map instead of a column at its side.
    const narrow = compactRef.current;
    const panel = panelOpenRef.current && !narrow ? PANEL_SPACE : 0;
    const sheet = panelOpenRef.current && narrow ? sheetH.get() + 8 : 0;
    // New cards sit wholly inside the free area, clear of the minimise
    // button and the bottom inset.
    const free: Rect = { x: 8, y: 8, w: W - panel - 16, h: H - 16 - Math.max(detailBottomInset, sheet) };
    // The minimise button and zoom pill's corner: 18px in, 36px and 81px, 8px apart.
    const minimise: Rect = { x: 0, y: 0, w: 150, h: 64 };
    const shown = detailRef.current;
    const placed: Rect[] = [];
    const fits = (rect: Rect, gap: number) => !placed.some((p) => overlaps(p, rect, gap));
    const next = new Map<string, MarkerKind>();
    const points = new Map(places.map((r) => [r.id, map.project([r.lng, r.lat])]));

    // Cards: the selected place first, then the cards already showing, then
    // the rest, each in ranked order.
    const wasCard = (r: P) => shown.get(r.id) === "card";
    const selected = places.find((r) => r.id === selectedId);
    const order = [
      ...(selected ? [selected] : []),
      ...places.filter((r) => r !== selected && wasCard(r)),
      ...places.filter((r) => r !== selected && !wasCard(r)),
    ];
    for (const r of order) {
      const pt = points.get(r.id)!;
      const card: Rect = { x: pt.x - DETAIL_CARD.w / 2, y: pt.y - DETAIL_CARD.h - 4, w: DETAIL_CARD.w, h: DETAIL_CARD.h };
      const room =
        card.x >= free.x &&
        card.x + card.w <= free.x + free.w &&
        card.y >= free.y &&
        card.y + card.h <= free.y + free.h &&
        !overlaps(minimise, card, 8);
      if ((wasCard(r) || room) && fits(card, 8)) {
        placed.push(card);
        next.set(r.id, "card");
      }
    }

    // Pins for the rest. One already showing stays wherever it is; a new one
    // only where it shows, left of the panel.
    for (const r of places) {
      if (next.has(r.id)) continue;
      const pt = points.get(r.id)!;
      const rect = pinRect(pt, pinWidth);
      if (!shown.has(r.id)) {
        const onMap = pt.x >= -pinWidth && rect.x + rect.w <= W - panel - 4 && pt.y >= 0 && pt.y <= H - sheet + PIN_HEIGHT;
        if (!onMap || overlaps(minimise, rect, 2)) continue;
      }
      if (fits(rect, 2)) {
        placed.push(rect);
        next.set(r.id, "pin");
      }
    }

    const prev = shown;
    if (prev.size === next.size && [...next].every(([id, kind]) => prev.get(id) === kind)) return;
    const added = [...next.keys()].filter((id) => !prev.has(id));
    detailRef.current = next;
    setDelays((d) => {
      const n = { ...d };
      added.forEach((id) => (n[id] = 0));
      return n;
    });
    setDetailMarkers(next);
  }, [places, selectedId, detailBottomInset, pinWidth, sheetH]);

  /* ---------------------------------------------------------- geometry */

  /** Re-reads the chat window: where the card sits now, and the thread's visible box. */
  const syncChatGeometry = useCallback(() => {
    const stageEl = stageRef.current;
    const placeholder = placeholderRef.current;
    if (!stageEl || !placeholder) return;
    const frame = stageFrame(stageEl);
    setScaled(Math.abs(frame.scale - 1) > 0.001);
    const P = relativeRect(placeholder, frame);
    const V = viewportRef?.current ? relativeRect(viewportRef.current, frame) : { x: 0, y: 0, w: frame.w, h: frame.h };
    const h = homeRef.current;
    const t = { x: P.x - h.x, y: P.y - h.y };
    geom.current = { tx: t.x, ty: t.y, clip: intersect(h, { x: V.x - t.x, y: V.y - t.y, w: V.w, h: V.h }) };
    tick.set(tick.get() + 1);
  }, [stageRef, viewportRef, tick]);

  /**
   * Anchors the window where the card is now. With a map already up, keeps
   * the spot under the window's centre in place across the stage resize.
   */
  const anchor = useCallback(() => {
    const stageEl = stageRef.current;
    const placeholder = placeholderRef.current;
    if (!stageEl || !placeholder) return;
    const frame = stageFrame(stageEl);
    const map = mapRef.current;
    const prev = homeRef.current;
    const keep =
      map && prev.w > 0
        ? modeRef.current === "chat"
          ? map.unproject([prev.x + prev.w / 2, prev.y + prev.h / 2])
          : map.getCenter()
        : null;
    // The map layer is the stage's size, so a window anchored past its edge
    // (the card not yet scrolled fully into view) would never draw that part:
    // anchor it inside the stage, and let the layer's offset carry it to the card.
    const at = relativeRect(placeholder, frame);
    const P = {
      ...at,
      x: Math.min(Math.max(at.x, 0), Math.max(0, frame.w - at.w)),
      y: Math.min(Math.max(at.y, 0), Math.max(0, frame.h - at.h)),
    };
    // Nothing moved (the observer's first call, a re-run with new places):
    // leave the camera alone, so a fit in flight isn't cut short.
    const size = stageSizeRef.current;
    const still = prev.x === P.x && prev.y === P.y && prev.w === P.w && prev.h === P.h && size.w === frame.w && size.h === frame.h;
    homeRef.current = P;
    stageSizeRef.current = { w: frame.w, h: frame.h };
    setHome(P);
    setStageSize({ w: frame.w, h: frame.h });
    if (map && !still) {
      map.resize();
      if (keep) {
        map.jumpTo({ center: keep });
        if (modeRef.current === "chat") {
          map.panBy([frame.w / 2 - (P.x + P.w / 2), frame.h / 2 - (P.y + P.h / 2)], { animate: false });
        }
      }
    }
    syncChatGeometry();
    placeMarkers();
  }, [stageRef, syncChatGeometry, placeMarkers]);

  // After the commit, not in a layout effect: React runs a child's layout
  // effects before it attaches its parents' refs, so a widget rendered in
  // the same pass as its stage would read null there and never draw.
  useEffect(() => {
    setStage(stageRef.current);
  }, [stageRef]);

  useLayoutEffect(() => {
    if (!stage) return;
    anchor();
    const observer = new ResizeObserver(() => anchor());
    observer.observe(stage);
    if (placeholderRef.current) observer.observe(placeholderRef.current);
    return () => observer.disconnect();
  }, [stage, anchor]);

  // Follow the thread's scroll in chat view.
  useEffect(() => {
    const viewport = viewportRef?.current;
    if (!viewport) return;
    let frame = 0;
    const onScroll = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(syncChatGeometry);
    };
    viewport.addEventListener("scroll", onScroll, { passive: true });
    // Content above the card can grow without a scroll; follow that too.
    const observer = new ResizeObserver(onScroll);
    observer.observe(viewport);
    if (viewport.firstElementChild) observer.observe(viewport.firstElementChild);
    return () => {
      cancelAnimationFrame(frame);
      viewport.removeEventListener("scroll", onScroll);
      observer.disconnect();
    };
  }, [viewportRef, syncChatGeometry]);

  /* --------------------------------------------------------------- map */

  const handlers = useRef({ placeMarkers, syncList, layoutDetail, cullChatPins });
  useLayoutEffect(() => {
    handlers.current = { placeMarkers, syncList, layoutDetail, cullChatPins };
  });

  const layerOn = Boolean(stage) && stageSize.w > 0;

  /** The places' frame in the chat window: clear of its edges, of the card column, or (compact) of the strip. */
  const framePadding = useCallback(
    (h: Rect, W: number, H: number) => {
      const narrow = compactRef.current;
      return {
        top: Math.max(0, h.y + 56),
        left: Math.max(0, h.x + (narrow ? 28 : 40)),
        right: Math.max(0, W - h.x - h.w + (narrow ? 28 : columnWidth + 40)),
        bottom: Math.max(0, H - h.y - h.h + (narrow ? STRIP_HEIGHT + 28 : 28)),
      };
    },
    [columnWidth],
  );

  useEffect(() => {
    if (!layerOn || !mapElRef.current) return;
    let disposed = false;
    let listTimer = 0;
    const container = mapElRef.current;

    (async () => {
      const maplibre = await import("maplibre-gl");
      if (disposed) return;
      // Bundlers move the library away from its worker file; fetch the
      // worker that matches the installed version from the CDN instead.
      if (!maplibre.getWorkerUrl()) {
        maplibre.setWorkerUrl(`https://cdn.jsdelivr.net/npm/maplibre-gl@${maplibre.getVersion()}/dist/maplibre-gl-worker.mjs`);
      }
      const h = homeRef.current;
      const { w: W, h: H } = stageSizeRef.current;
      const framed = initialIds.map((id) => byId.get(id)).filter((r): r is P => Boolean(r));
      const lngs = framed.map((r) => r.lng);
      const lats = framed.map((r) => r.lat);
      const map = new maplibre.Map({
        container,
        style: placesMapStyle(document.documentElement.classList.contains("dark") ? "dark" : "light", routeRef.current),
        bounds: [
          [Math.min(...lngs), Math.min(...lats)],
          [Math.max(...lngs), Math.max(...lats)],
        ],
        fitBoundsOptions: { padding: framePadding(h, W, H) },
        maxBounds,
        minZoom: 12,
        maxZoom: 18,
        attributionControl: false,
        trackResize: false,
        dragRotate: false,
        pitchWithRotate: false,
        touchPitch: false,
        keyboard: false,
        scrollZoom: false,
        renderWorldCopies: false,
        fadeDuration: 120,
      });
      map.touchZoomRotate.disableRotation();
      mapRef.current = map;

      map.on("move", () => {
        handlers.current.placeMarkers();
        if (modeRef.current === "chat" && phaseRef.current === "idle") {
          window.clearTimeout(listTimer);
          listTimer = window.setTimeout(() => handlers.current.syncList(0), 90);
        }
      });
      map.on("zoomend", () => {
        const z = map.getZoom();
        setZoomEdge(z <= map.getMinZoom() + 0.01 ? "min" : z >= map.getMaxZoom() - 0.01 ? "max" : null);
      });
      map.on("moveend", () => {
        if (phaseRef.current !== "idle") return;
        if (modeRef.current === "detail") handlers.current.layoutDetail();
        else handlers.current.cullChatPins();
      });
      map.once("load", () => {
        if (!disposed) setReady(true);
      });
      handlers.current.placeMarkers();
    })();

    return () => {
      disposed = true;
      window.clearTimeout(listTimer);
      mapRef.current?.remove();
      mapRef.current = null;
    };
    // The map is built once; later prop changes don't rebuild it.
  }, [layerOn]);

  useEffect(() => {
    mapRef.current?.setStyle(placesMapStyle(theme, routeRef.current));
  }, [theme]);

  // A new itinerary: redraw the line (or add it, if the map had none).
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !map.isStyleLoaded()) return;
    const source = map.getSource("places-route") as { setData?: (d: unknown) => void } | undefined;
    const drawn = Boolean(source);
    const wanted = routeCoords.length > 1;
    if (drawn && wanted) source?.setData?.(placesRouteData(routeCoords));
    else if (drawn !== wanted) map.setStyle(placesMapStyle(document.documentElement.classList.contains("dark") ? "dark" : "light", routeCoords));
  }, [routeCoords]);

  // A new set of places (a filter, say): place the markers that just
  // mounted, then, in the chat, frame the set clear of the card column and
  // let the column and pins follow the map there. Keep `places` stable
  // between renders (a constant or a memo), or this runs every render.
  const placesRef = useRef(places);
  useEffect(() => {
    if (placesRef.current === places) return;
    placesRef.current = places;
    const map = mapRef.current;
    if (!map) return;
    handlers.current.placeMarkers();
    if (modeRef.current === "detail") {
      handlers.current.layoutDetail();
      return;
    }
    if (places.length === 0) return;
    const h = homeRef.current;
    const { w: W, h: H } = stageSizeRef.current;
    const lngs = places.map((r) => r.lng);
    const lats = places.map((r) => r.lat);
    map.fitBounds(
      [
        [Math.min(...lngs), Math.min(...lats)],
        [Math.max(...lngs), Math.max(...lats)],
      ],
      {
        padding: framePadding(h, W, H),
        maxZoom: 16,
        duration: reduceMotion ? 0 : 650,
      },
    );
    handlers.current.cullChatPins();
    handlers.current.syncList(0.05);
  }, [places, framePadding, reduceMotion]);

  /* ------------------------------------------------------------ reveal */

  useEffect(() => {
    // Fade the map in once it has drawn (or after 2.5s regardless), sweep a
    // scan up its window, then let the pins and cards blur in, 0.1s apart,
    // as the scan's front leaves over the top.
    const start = () => {
      animate(layerOpacity, 1, { duration: reduceMotion ? 0.2 : 0.5, ease: [0.25, 0.1, 0.25, 1] });
      animate(layerBlur, 0, { duration: reduceMotion ? 0 : 0.5, ease: [0.25, 0.1, 0.25, 1] });
      const place = () => {
        setRevealed(true);
        handlers.current.syncList(0.1);
        handlers.current.cullChatPins();
      };
      if (!intro) {
        layerOpacity.set(1);
        layerBlur.set(0);
        return [window.setTimeout(place, 0), window.setTimeout(() => setQuiet(false), 400)];
      }
      if (reduceMotion) return [window.setTimeout(place, 0)];
      const { enabled, delay, duration, placesAt } = scanSettingsRef.current;
      if (!enabled) return [window.setTimeout(place, 250)];
      const scan = () => {
        const map = mapRef.current;
        if (!map) return;
        // The window as the layer's clip draws it (the map's canvas fills the layer).
        const c = geom.current.clip;
        const p = progress.get();
        const { w: W, h: H } = stageSizeRef.current;
        scanRef.current?.run(map.getCanvas(), { x: lerp(c.x, 0, p), y: lerp(c.y, 0, p), w: lerp(c.w, W, p), h: lerp(c.h, H, p) });
      };
      return [
        window.setTimeout(scan, delay * 1000),
        window.setTimeout(place, (delay + duration * placesAt) * 1000),
      ];
    };
    if (ready && show) {
      const timers = start();
      return () => timers.forEach((t) => window.clearTimeout(t));
    }
    if (ready) return;
    const fallback = window.setTimeout(() => setReady(true), 2500);
    return () => window.clearTimeout(fallback);
  }, [ready, show, intro, layerOpacity, layerBlur, reduceMotion, progress]);

  /* ------------------------------------------------------ expand/collapse */

  const setModeBoth = (m: Mode) => {
    modeRef.current = m;
    setMode(m);
  };
  const setPhaseBoth = (p: Phase) => {
    phaseRef.current = p;
    setPhase(p);
  };

  const setPanelOpen = useCallback((open: boolean) => {
    panelOpenRef.current = open;
    setPanelOpenState(open);
  }, []);

  /** Detail view: show a place in the panel, opening the panel if it was closed. */
  const select = useCallback(
    (id: string) => {
      setSelectedId(id);
      if (!panelOpenRef.current) {
        if (compactRef.current) {
          sheetH.set(sheetStops(stageSizeRef.current.h).peek);
          setSheetFull(false);
        }
        setPanelOpen(true);
      }
    },
    [setPanelOpen, sheetH],
  );

  const expand = useCallback(
    (id?: string) => {
      const map = mapRef.current;
      if (!map) return;
      if (modeRef.current === "detail") {
        // Not while it closes: the panel would come back over the chat.
        if (id && phaseRef.current === "idle") select(id);
        return;
      }
      // The scan only fits the small window: opening the map ends it.
      scanRef.current?.stop();
      if (phaseRef.current !== "idle") return;
      const target = byId.get(id ?? listIds[0] ?? initialIds[0]!) ?? places[0]!;
      setSelectedId(target.id);
      syncChatGeometry();
      chatCamera.current = { center: map.getCenter(), zoom: map.getZoom() };
      setModeBoth("detail");
      setPhaseBoth("expanding");
      setList([]);
      onExpandedChange?.(true);
      map.scrollZoom.enable();

      const { w: W, h: H } = stageSizeRef.current;
      const duration = reduceMotion ? 0.25 : 0.75;
      // The place lands in the middle of the map the panel leaves: left of
      // it, or (compact) above the sheet, which opens at its peek.
      const peek = sheetStops(H).peek;
      if (compactRef.current) {
        sheetH.set(peek);
        setSheetFull(false);
      }
      map.easeTo({
        center: [target.lng, target.lat],
        zoom: Math.min(map.getZoom() + 0.6, 16.5),
        offset: compactRef.current ? [0, -peek / 2 + 40] : [(W - PANEL_SPACE) / 2 - W / 2, 60],
        duration: duration * 1000,
        easing: (t) => 1 - Math.pow(1 - t, 3),
      });
      animate(progress, 1, { duration, ease: STAGE_EASE, delay: reduceMotion ? 0 : 0.08 }).then(() => {
        setPhaseBoth("idle");
        handlers.current.layoutDetail();
      });
      window.setTimeout(() => setPanelOpen(true), reduceMotion ? 0 : 420);
    },
    [byId, initialIds, listIds, onExpandedChange, progress, reduceMotion, places, select, setList, setPanelOpen, sheetH, syncChatGeometry],
  );

  const closePanel = () => {
    if (modeRef.current !== "detail" || phaseRef.current !== "idle") return;
    setPanelOpen(false);
  };

  const collapse = useCallback(() => {
    const map = mapRef.current;
    if (!map || modeRef.current !== "detail" || phaseRef.current !== "idle") return;
    setPanelOpen(false);
    detailRef.current = new Map();
    setDetailMarkers(new Map());
    setPhaseBoth("collapsing");
    onExpandedChange?.(false);
    map.scrollZoom.disable();
    syncChatGeometry();
    const duration = reduceMotion ? 0.25 : 0.7;
    const camera = chatCamera.current;
    if (camera) {
      window.setTimeout(
        () => map.easeTo({ ...camera, duration: duration * 1000, easing: (t) => 1 - Math.pow(1 - t, 3) }),
        reduceMotion ? 0 : 120,
      );
    }
    animate(progress, 0, { duration, ease: STAGE_EASE, delay: reduceMotion ? 0 : 0.12 }).then(() => {
      setModeBoth("chat");
      setPhaseBoth("idle");
      handlers.current.syncList(0.05);
      handlers.current.cullChatPins();
    });
  }, [onExpandedChange, progress, reduceMotion, setPanelOpen, syncChatGeometry]);

  // One handle for the widget's life: it reads the latest actions through a
  // ref, so a callback `controlRef` isn't called again on every render.
  const actions = useRef({ expand, collapse, byId });
  useLayoutEffect(() => {
    actions.current = { expand, collapse, byId };
  });
  useImperativeHandle(
    controlRef,
    () => ({
      open: (id) => {
        if (!mapRef.current || phaseRef.current !== "idle" || !actions.current.byId.has(id)) return false;
        actions.current.expand(id);
        return true;
      },
      close: () => {
        if (!mapRef.current || modeRef.current !== "detail" || phaseRef.current !== "idle") return false;
        actions.current.collapse();
        return true;
      },
      map: () => mapRef.current,
    }),
    [],
  );

  useEffect(() => {
    if (mode !== "detail") return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      // An inert stage isn't the person's to drive (a scripted tour, say): its Escape is the page's.
      if (stageRef.current?.closest("[inert]")) return;
      if (panelOpenRef.current && phaseRef.current === "idle") setPanelOpen(false);
      else collapse();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [mode, collapse, setPanelOpen, stageRef]);

  // A new selection, or the panel closing or opening, re-plans which places get cards.
  useEffect(() => {
    if (modeRef.current === "detail" && phaseRef.current === "idle") layoutDetail();
  }, [selectedId, panelOpen, layoutDetail]);

  /** In chat view the wheel belongs to the thread, not the map. */
  const onWheel = (e: ReactWheelEvent) => {
    if (modeRef.current !== "chat") return;
    if ((e.target as HTMLElement).closest("[data-map-column]")) return;
    viewportRef?.current?.scrollBy({ top: e.deltaY });
  };

  /* ------------------------------------------------------------ render */

  const selected = byId.get(selectedId!) ?? places[0];
  const chatMarkersOn = revealed && mode === "chat" && phase === "idle";
  const column = (
    <AnimatePresence>
      {chatMarkersOn && (
        <motion.div
          key="column"
          data-map-column
          initial={false}
          exit={{ opacity: 0, filter: "blur(6px)", transition: { duration: 0.2 } }}
          className={cx(
            "pointer-events-auto absolute z-[3] overscroll-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
            // Compact: the strip runs the window's full width, so cards scroll
            // out to its edges; the 8px inset is padding, at rest and on snap.
            compact ? "snap-x snap-mandatory overflow-x-auto overflow-y-hidden scroll-px-2" : "overflow-y-auto",
          )}
          style={
            compact
              ? { left: home.x, top: home.y + home.h - 8 - STRIP_HEIGHT, width: home.w, height: STRIP_HEIGHT }
              : { left: home.x + home.w - 8 - columnWidth, top: home.y + 8, width: columnWidth, height: home.h - 8 }
          }
        >
          <div className={compact ? "flex w-max flex-row gap-2 px-2" : "flex flex-col gap-2 pb-2"}>
            <AnimatePresence mode="popLayout" initial>
              {listIds.map((id) => {
                const r = byId.get(id);
                if (!r) return null;
                return (
                  <motion.div
                    key={id}
                    data-place-id={id}
                    layout="position"
                    variants={BLUR_IN}
                    custom={delays[id] ?? 0}
                    initial={quiet ? false : "hidden"}
                    animate="shown"
                    exit="gone"
                    className={cx("origin-top", compact && "snap-start")}
                  >
                    <CardSlot render={renderCard} place={r} variant={compact || layout === "tiles" ? "tile" : "row"} onOpen={expand} />
                  </motion.div>
                );
              })}
            </AnimatePresence>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );

  /** A step in or out about the middle of the map you can see: left of the panel, above the sheet. */
  const zoomBy = (delta: 1 | -1) => {
    const map = mapRef.current;
    if (!map) return;
    const { w: W, h: H } = stageSizeRef.current;
    const narrow = compactRef.current;
    const panel = panelOpenRef.current && !narrow ? PANEL_SPACE : 0;
    const sheet = panelOpenRef.current && narrow ? sheetH.get() : 0;
    const around = map.unproject([(W - panel) / 2, (H - sheet) / 2]);
    map.easeTo({ zoom: map.getZoom() + delta, around, duration: reduceMotion ? 0 : 320 });
  };

  const kindOf = (id: string): MarkerKind | undefined =>
    chatMarkersOn ? (chatPins.has(id) ? "pin" : undefined) : mode === "detail" ? detailMarkers.get(id) : undefined;

  const panel = selected ? (
    <PanelSlot
      render={renderPanel}
      place={selected}
      slot={{
        saved: savedIds.has(selected.id),
        onSavedChange: (on) =>
          setSavedIds((ids) => {
            const next = new Set(ids);
            if (on) next.add(selected.id);
            else next.delete(selected.id);
            return next;
          }),
        onClose: closePanel,
        refract: !scaled,
        // The sheet keeps a strip above the scroller for its grabber.
        className: compact ? "min-h-0 flex-1 pt-3" : "min-h-0 flex-1",
      }}
    />
  ) : null;

  /* ------------------------------------------------- the compact sheet */

  const snapSheet = (to: number) => {
    setSheetFull(to > sheetStops(stageSizeRef.current.h).peek + 1);
    animate(sheetH, to, { duration: reduceMotion ? 0.15 : 0.35, ease: [0.22, 1, 0.36, 1] }).then(() => handlers.current.layoutDetail());
  };
  /** Where a drag of the handle lets go: a flick goes its way; otherwise the nearest stop, or closed below most of the peek. */
  const settleSheet = (velocity: number) => {
    const { peek, full } = sheetStops(stageSizeRef.current.h);
    const h = sheetH.get();
    if (velocity < -400) return snapSheet(full);
    if (velocity > 400) return h > peek + 24 ? snapSheet(peek) : closePanel();
    if (h < peek * 0.7) return closePanel();
    snapSheet(h > (peek + full) / 2 ? full : peek);
  };

  const layer = (
    <div className="pointer-events-none absolute inset-0 z-30" data-gen-ui-places-stage>
      <motion.div
        className="pointer-events-auto absolute inset-0"
        style={{ x: tx, y: ty, clipPath, opacity: layerOpacity, filter: layerFilter }}
        onWheel={onWheel}
      >
        <div className="absolute inset-0">
          <div ref={mapElRef} className="h-full w-full" />
        </div>

        <MapScan ref={scanRef} />

        <div className="pointer-events-none absolute inset-0">
          {places.map((r) => {
            const id = r.id;
            const kind = kindOf(id);
            return (
              <div
                key={id}
                ref={markerRef(id)}
                data-place-marker
                data-place-id={id}
                // Cards over pins; the hovered marker over both, so a pin
                // that grows clears its neighbours.
                className={cx("absolute top-0 left-0 will-change-transform hover:z-[3]", kind === "card" ? "z-[2]" : "z-[1]")}
              >
                {/* A zero-width column centred on the spot: a card that leaves
                    keeps its place over it, foot on the spot, whatever takes
                    its room (a pin is narrower and shorter). */}
                <div className="pointer-events-auto absolute bottom-0 left-0 flex w-0 flex-col items-center">
                  <AnimatePresence mode="popLayout" anchorY="bottom">
                    {kind === "card" && (
                      // Cards genie out of their spot and back into it, where the pin takes over.
                      <GenieMarker key={`${mode}-card`} delay={delays[id] ?? 0} backdropBlur={6} radius={16} className="pb-1">
                        <button
                          type="button"
                          onClick={() => select(id)}
                          onPointerDown={(e) => e.stopPropagation()}
                          aria-label={`Show ${r.name}`}
                          aria-pressed={panelOpen && id === selectedId}
                          // Hover and focus grow the card by a twentieth from
                          // its foot, over its spot, like the pins.
                          className="block origin-bottom cursor-pointer rounded-2xl text-start outline-none transition-[scale] duration-200 ease-out hover:scale-105 focus-visible:scale-105 focus-visible:ring-2 focus-visible:ring-border-focus-ring motion-reduce:transition-none"
                        >
                          <CardSlot render={renderCard} place={r} variant="marker" onOpen={select} />
                        </button>
                      </GenieMarker>
                    )}
                    {kind === "pin" && (
                      <motion.div
                        key={`${mode}-pin`}
                        variants={BLUR_IN}
                        custom={delays[id] ?? 0}
                        initial={quiet ? false : "hidden"}
                        animate="shown"
                        exit="gone"
                        className="origin-bottom"
                      >
                        <PinSlot
                          pin={pin}
                          place={r}
                          width={pinWidth}
                          onPress={() => (mode === "detail" ? select(id) : expand(id))}
                        />
                      </motion.div>
                    )}
                  </AnimatePresence>
                </div>
              </div>
            );
          })}
        </div>

        {column}

        {/* The landing page's liquid glass: 32px at the window's corner,
            growing into the 36px minimise button at 18,18 of the stage. */}
        <motion.div
          className="pointer-events-auto absolute z-[4]"
          style={{ left: buttonLeft, top: buttonTop, width: buttonSize, height: buttonSize, opacity: revealed ? 1 : 0 }}
        >
          <GlassIconButton
            label={mode === "detail" ? "Collapse map" : "Expand map"}
            onPress={() => (mode === "detail" ? collapse() : expand())}
            refract={!scaled}
            className="size-full"
          >
          <motion.span className="relative block" style={{ width: iconSize, height: iconSize }}>
            <AnimatePresence initial={false}>
              <motion.span
                key={mode}
                className="absolute inset-0"
                initial={{ opacity: 0, rotate: -45 }}
                animate={{ opacity: 1, rotate: 0 }}
                exit={{ opacity: 0, rotate: 45 }}
                transition={{ duration: 0.25 }}
              >
                {mode === "detail" ? (
                  <RiCollapseDiagonalFill className="size-full" aria-hidden />
                ) : (
                  <RiExpandDiagonalFill className="size-full" aria-hidden />
                )}
              </motion.span>
            </AnimatePresence>
          </motion.span>
          </GlassIconButton>
        </motion.div>

        {/* The full map's zoom, beside the minimise button once the map has opened. */}
        <AnimatePresence>
          {mode === "detail" && phase === "idle" && revealed && (
            <motion.div
              key="zoom"
              className="pointer-events-auto absolute top-[18px] left-[62px] z-[4]"
              initial={{ opacity: 0, x: -6 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: -6 }}
              transition={{ duration: reduceMotion ? 0 : 0.25, ease: [0.22, 1, 0.36, 1] }}
            >
              <GlassIconButtonGroup
                label="Zoom"
                refract={!scaled}
                items={[
                  { label: "Zoom in", onPress: () => zoomBy(1), disabled: zoomEdge === "max", icon: <RiAddLine className="size-5" aria-hidden /> },
                  { label: "Zoom out", onPress: () => zoomBy(-1), disabled: zoomEdge === "min", icon: <RiSubtractLine className="size-5" aria-hidden /> },
                ]}
              />
            </motion.div>
          )}
        </AnimatePresence>

        <motion.div
          className="pointer-events-auto absolute z-[4] flex items-center gap-1"
          style={{ left: creditLeft, top: creditTop, opacity: revealed ? 1 : 0 }}
        >
          <TooltipTrigger delay={200}>
            <Focusable>
              <button
                type="button"
                aria-label="Map credits"
                aria-expanded={creditOpen}
                onClick={() => setCreditOpen((o) => !o)}
                onPointerDown={(e) => e.stopPropagation()}
                className="flex size-5 cursor-pointer items-center justify-center rounded-full bg-map-control-background text-map-control-foreground/70 outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring"
              >
                <RiInformationLine className="size-3.5" aria-hidden />
              </button>
            </Focusable>
            <Tooltip size="sm">Map credits</Tooltip>
          </TooltipTrigger>
          {creditOpen && (
            <a
              href="https://www.openstreetmap.org/copyright"
              target="_blank"
              rel="noreferrer"
              className="rounded-full bg-map-control-background px-2 py-0.5 text-caption-2-medium whitespace-nowrap text-map-control-foreground/80"
            >
              {PLACES_MAP_ATTRIBUTION}
            </a>
          )}
        </motion.div>
      </motion.div>

      <AnimatePresence>
        {panelOpen &&
          (compact ? (
            <motion.div
              key="sheet"
              className="pointer-events-auto absolute inset-x-2 bottom-2 flex flex-col"
              style={{ height: sheetH }}
              initial={{ y: "calc(100% + 16px)" }}
              animate={{ y: 0, transition: { duration: reduceMotion ? 0.2 : 0.5, ease: [0.22, 1, 0.36, 1] } }}
              exit={{ y: "calc(100% + 16px)", transition: { duration: reduceMotion ? 0.15 : 0.3, ease: [0.4, 0, 1, 1] } }}
            >
              <motion.button
                type="button"
                aria-label={sheetFull ? "Show less of the details" : "Show more of the details"}
                aria-expanded={sheetFull}
                onPanStart={() => {
                  panned.current = true;
                  panFrom.current = sheetH.get();
                }}
                onPan={(_, info) => {
                  const { full } = sheetStops(stageSizeRef.current.h);
                  sheetH.set(Math.min(full, Math.max(120, panFrom.current - info.offset.y)));
                }}
                onPanEnd={(_, info) => settleSheet(info.velocity.y)}
                onClick={() => {
                  if (panned.current) {
                    panned.current = false;
                    return;
                  }
                  const { peek, full } = sheetStops(stageSizeRef.current.h);
                  snapSheet(sheetFull ? peek : full);
                }}
                className="group absolute top-0 left-1/2 z-30 flex h-5 w-24 -translate-x-1/2 cursor-grab touch-none items-start justify-center pt-1 outline-none active:cursor-grabbing"
              >
                <span className="h-[5px] w-9 rounded-full bg-foreground-icon-quaternary transition-colors group-hover:bg-foreground-icon-tertiary group-focus-visible:ring-2 group-focus-visible:ring-border-focus-ring" />
              </motion.button>
              {panel}
            </motion.div>
          ) : (
            <motion.div
              key="panel"
              className="pointer-events-auto absolute top-3 right-3 bottom-3 flex w-[439px] max-w-[calc(100%-24px)]"
              initial={{ x: "calc(100% + 24px)" }}
              animate={{ x: 0, transition: { duration: reduceMotion ? 0.2 : 0.55, ease: [0.22, 1, 0.36, 1] } }}
              exit={{ x: "calc(100% + 24px)", transition: { duration: reduceMotion ? 0.15 : 0.32, ease: [0.4, 0, 1, 1] } }}
            >
              {panel}
            </motion.div>
          ))}
      </AnimatePresence>
    </div>
  );

  return (
    <>
      <div
        ref={placeholderRef}
        role="region"
        aria-label={label}
        className={cx(
          "relative w-full rounded-3xl transition-colors duration-300",
          show && !revealed ? "bg-background-tertiary-default" : "bg-transparent",
          className,
        )}
        style={{ height: compact ? CARD_HEIGHT_COMPACT : CARD_HEIGHT }}
      />
      {layerOn && stage ? createPortal(layer, stage) : null}
    </>
  );
}
