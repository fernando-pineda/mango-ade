"use client";

import type { ComponentType, CSSProperties, JSX, ReactNode } from "react";
import {
  RiDirectionFill,
  RiGlobalFill,
  RiMapPinLine,
  RiPhoneFill,
  RiShare2Line,
} from "@remixicon/react";
import { Focusable } from "react-aria-components";
import { Tooltip, TooltipTrigger } from "@/components/base/tooltip/tooltip";
import { cx } from "@/utils/cx";

/**
 * The places widgets' shared card kit: the action pills, the five-star
 * rating, the glass cards that sit beside and on the map, and the map pin.
 * Every vertical (restaurants, hotels, cinemas...) builds its cards from
 * these, so they measure the same: rows 295×124, tiles 146×192, map
 * markers 146×160, pins 35px tall.
 */

export type PlaceIcon = ComponentType<{ className?: string }>;

/** Every map widget needs these four fields; the rest is the vertical's own. */
export interface PlaceBase {
  id: string;
  name: string;
  lat: number;
  lng: number;
}

/* ---------------------------------------------------------------- actions */

/**
 * One action pill. With an `href` it renders a link (external ones open a new
 * tab); with `onPress` a button. `primary` takes the blue gradient: one per
 * row, first.
 */
export interface PlaceAction {
  id: string;
  label: string;
  icon: PlaceIcon;
  href?: string;
  onPress?: () => void;
  primary?: boolean;
}

/** Directions to a point, in whatever maps app the visitor has. */
export function routeAction(place: PlaceBase, primary = false): PlaceAction {
  return {
    id: "route",
    label: "Route",
    icon: RiDirectionFill,
    href: `https://www.google.com/maps/dir/?api=1&destination=${place.lat},${place.lng}`,
    primary,
  };
}

export function callAction(phone: string): PlaceAction {
  return { id: "call", label: "Call", icon: RiPhoneFill, href: `tel:${phone.replace(/\s/g, "")}` };
}

export function webAction(url: string): PlaceAction {
  return { id: "web", label: "Web", icon: RiGlobalFill, href: url };
}

/** The system share sheet where there is one, the clipboard otherwise. */
export function shareAction(title: string, text: string, url: string): PlaceAction {
  return {
    id: "share",
    label: "Share",
    icon: RiShare2Line,
    onPress: () => {
      if (typeof navigator === "undefined") return;
      if (navigator.share) navigator.share({ title, text, url }).catch(() => {});
      else navigator.clipboard?.writeText(`${title}, ${text} ${url}`).catch(() => {});
    },
  };
}

const pill = {
  // The primary gradient, and the soft blue of ghost buttons with the
  // Figma's blue/600 label (map-action-foreground) for the rest.
  primary: "bg-button-primary text-text-white",
  soft: "bg-button-ghost-background text-map-action-foreground hover:bg-button-ghost-hover active:bg-button-ghost-active",
};

/**
 * A pill action. `sm` is the 28px card row (12.25px label, 15.75px glyph),
 * `md` the 36px panel row that splits the width evenly, `icon` the 28px round
 * glyph-only button of the narrow cards, named in a tooltip on hover and focus.
 */
export function ActionPill({
  action,
  size,
  placeName,
}: {
  action: PlaceAction;
  size: "sm" | "md" | "icon";
  /** Names the place in an icon-only button's label ("Route: Rules"). */
  placeName?: string;
}) {
  const Icon = action.icon;
  const className = cx(
    "button-press-motion inline-flex shrink-0 cursor-pointer items-center justify-center overflow-hidden rounded-full outline-none select-none",
    "focus-visible:ring-2 focus-visible:ring-border-focus-ring focus-visible:ring-offset-1",
    action.primary ? pill.primary : pill.soft,
    size === "sm" && "h-7 gap-[1.75px] px-[7px] text-[12.25px] leading-[17.5px] font-medium", // raw Figma 12.25/17.5 label, no token yet
    size === "sm" && action.primary && "px-2",
    size === "md" && "h-9 min-w-0 flex-1 gap-[1.75px] px-2 text-body-medium",
    // A narrow row (a phone's sheet) keeps the primary's label and shows the rest as glyphs.
    size === "md" && !action.primary && "@max-[360px]:w-11 @max-[360px]:flex-none @max-[360px]:px-0",
    size === "icon" && "size-7",
  );
  const content = (
    <>
      <Icon className={cx("relative shrink-0", size === "md" ? "size-[17.5px]" : "size-[15.75px]")} aria-hidden />
      {size !== "icon" && (
        <span
          className={cx(
            "relative truncate",
            size === "md" ? "px-[3.5px]" : "px-[1.75px]",
            size === "md" && !action.primary && "@max-[360px]:sr-only",
          )}
        >
          {action.label}
        </span>
      )}
    </>
  );
  const label = size === "icon" ? (placeName ? `${action.label}: ${placeName}` : action.label) : undefined;
  let control: JSX.Element;
  if (action.href) {
    const external = action.href.startsWith("http");
    control = (
      <a
        href={action.href}
        aria-label={label}
        className={className}
        {...(external ? { target: "_blank", rel: "noreferrer" } : {})}
        onPointerDown={(e) => e.stopPropagation()}
      >
        {content}
      </a>
    );
  } else {
    control = (
      <button
        type="button"
        aria-label={label}
        className={className}
        onClick={action.onPress}
        onPointerDown={(e) => e.stopPropagation()}
      >
        {content}
      </button>
    );
  }
  if (size !== "icon") return control;
  return (
    <TooltipTrigger delay={200}>
      <Focusable>{control}</Focusable>
      <Tooltip size="sm">{action.label}</Tooltip>
    </TooltipTrigger>
  );
}

export function ActionRow({
  actions,
  size,
  placeName,
  className,
}: {
  actions: PlaceAction[];
  size: "sm" | "md" | "icon";
  placeName?: string;
  className?: string;
}) {
  return (
    <div className={cx("flex items-center gap-1.5", size === "md" && "@container", className)}>
      {actions.map((a) => (
        <ActionPill key={a.id} action={a} size={size} placeName={placeName} />
      ))}
    </div>
  );
}

/* ------------------------------------------------------------------ stars */

/**
 * The Figma star (Board UI, gen UI restaurants 5360:17540): a five-point star
 * with rounded tips on a 20px frame. The cards' 14px star (5360:17475) is the
 * same path at 0.7, so one path serves both sizes.
 */
const STAR_PATH =
  "M10.6133 15.5558C10.234 15.3435 9.77157 15.3435 9.39223 15.5558L6.48963 17.1806C5.55886 17.7016 4.44517 16.8924 4.65304 15.8462L5.30132 12.5836C5.38604 12.1572 5.24314 11.7174 4.92397 11.4223L2.48183 9.16385C1.69871 8.43964 2.1241 7.1304 3.18334 7.00481L6.48656 6.61316C6.91826 6.56198 7.29237 6.29017 7.47445 5.89542L8.8677 2.8749C9.31447 1.90631 10.6911 1.90631 11.1378 2.8749L12.531 5.89541C12.7131 6.29017 13.0872 6.56198 13.5189 6.61316L16.8222 7.00482C17.8814 7.13041 18.3068 8.43963 17.5237 9.16385L15.0816 11.4223C14.7624 11.7174 14.6195 12.1572 14.7042 12.5836L15.3525 15.8462C15.5604 16.8924 14.4467 17.7016 13.5159 17.1806L10.6133 15.5558Z";

/** One star in `currentColor`; size it with the class (it fills its box). */
export function PlaceStar({ className, style }: { className?: string; style?: CSSProperties }) {
  return (
    <svg viewBox="0 0 20 20" fill="currentColor" className={className} style={style} aria-hidden>
      <path d={STAR_PATH} />
    </svg>
  );
}

/**
 * Five stars, the last one lit to the rating's fraction. Figma: 20px stars
 * edge to edge, amber over gray/200 (gray/800 on the review cards).
 */
export function RatingStars({
  rating,
  size = 20,
  tone = "rating",
  className,
}: {
  rating: number;
  size?: number;
  tone?: "rating" | "ink";
  className?: string;
}) {
  return (
    <span role="img" aria-label={`${rating} out of 5 stars`} className={cx("flex shrink-0 items-center", className)}>
      {[0, 1, 2, 3, 4].map((i) => {
        const fill = Math.max(0, Math.min(1, rating - i));
        return (
          <span key={i} className="relative shrink-0" style={{ width: size, height: size }}>
            <PlaceStar className="absolute inset-0 size-full text-map-rating-empty" />
            {fill > 0 && (
              <span className="absolute inset-y-0 start-0 overflow-hidden" style={{ width: `${fill * 100}%` }}>
                <PlaceStar
                  className={cx("block", tone === "rating" ? "text-map-rating" : "text-map-rating-ink")}
                  style={{ width: size, height: size }}
                />
              </span>
            )}
          </span>
        );
      })}
    </span>
  );
}

/* ------------------------------------------------------------------ cards */

/**
 * The cards' glass: white at 80% over a 6px blur, radius 16, and the 0.5px
 * white edge. The edge is an inset shadow, not a border: browsers round a
 * border under 1px up to a full pixel, which also pushes the content in.
 */
export const PLACE_GLASS =
  "overflow-hidden rounded-2xl bg-map-glass-background shadow-[inset_0_0_0_0.5px_var(--color-map-glass-border)] backdrop-blur-[6px]";

/** What a card shows: the photo, the name, a meta line and a second line. */
export interface PlaceCardInfo {
  id: string;
  name: string;
  thumb: string;
  /** The rating line, after a star: "4.5 - Steakhouse". */
  meta: string;
  /** The glyph before `meta`; a rating star by default. */
  metaIcon?: PlaceIcon;
  /** A mark after `meta`, in its colour: a format's logo in place of its name. */
  metaMark?: ReactNode;
  /** The second line, after a pin: the street by default. */
  line: string;
  lineIcon?: PlaceIcon;
}

function Thumb({ src, className }: { src: string; className?: string }) {
  if (src === "") return <div aria-hidden className={cx("h-[74px] w-[134px] shrink-0 rounded-[10px] bg-background-tertiary-default", className)} />;
  return (
    <img src={src} alt="" draggable={false} className={cx("h-[74px] w-[134px] shrink-0 rounded-[10px] object-cover", className)} />
  );
}

function Title({ info, onOpen, className }: { info: PlaceCardInfo; onOpen?: (id: string) => void; className?: string }) {
  const base = cx("block truncate text-start text-body-2-medium text-text-primary", className);
  if (!onOpen) return <p className={base}>{info.name}</p>;
  return (
    <button
      type="button"
      onClick={() => onOpen(info.id)}
      onPointerDown={(e) => e.stopPropagation()}
      className={cx(
        base,
        "max-w-full cursor-pointer rounded-xs outline-none hover:underline hover:decoration-text-tertiary hover:underline-offset-2 focus-visible:ring-2 focus-visible:ring-border-focus-ring",
      )}
    >
      {info.name}
    </button>
  );
}

function Meta({ info }: { info: PlaceCardInfo }) {
  const Icon = info.metaIcon;
  return (
    <div className="flex items-center gap-0.5">
      {Icon ? (
        <Icon className="size-3.5 shrink-0 text-foreground-icon-secondary" aria-hidden />
      ) : (
        <PlaceStar className="size-3.5 shrink-0 text-map-rating" />
      )}
      <p className="truncate text-caption-1-regular text-text-secondary">{info.meta}</p>
      {info.metaMark && <span className="ms-1 flex shrink-0 text-text-secondary">{info.metaMark}</span>}
    </div>
  );
}

function Line({ info }: { info: PlaceCardInfo }) {
  const Icon = info.lineIcon ?? RiMapPinLine;
  return (
    <div className="flex min-w-0 items-center gap-0.5">
      <Icon className="size-3.5 shrink-0 text-foreground-icon-secondary" aria-hidden />
      <p className="truncate text-caption-1-regular text-text-secondary">{info.line}</p>
    </div>
  );
}

/** Layout 1: 295 x 124, photo beside the details, labelled actions underneath. */
export function PlaceRowCard({
  info,
  actions,
  onOpen,
  className,
}: {
  info: PlaceCardInfo;
  actions: PlaceAction[];
  onOpen?: (id: string) => void;
  className?: string;
}) {
  return (
    <article className={cx(PLACE_GLASS, "h-[124px] w-[295px] p-1.5", className)}>
      <div className="flex gap-2.5">
        <Thumb src={info.thumb} />
        <div className="flex min-w-0 flex-1 flex-col gap-1.5 pt-[7px] pe-3">
          <div className="flex flex-col gap-1">
            <Title info={info} onOpen={onOpen} />
            <Meta info={info} />
          </div>
          <Line info={info} />
        </div>
      </div>
      <ActionRow actions={actions} size="sm" className="mt-2 ms-0.5" />
    </article>
  );
}

/**
 * Layout 2 (146 x 192) and the detail map's marker card (146 x 160, no
 * actions): photo on top, details under it.
 */
export function PlaceTileCard({
  info,
  actions,
  onOpen,
  className,
}: {
  info: PlaceCardInfo;
  /** The icon actions; leave out for the map's marker card. */
  actions?: PlaceAction[];
  onOpen?: (id: string) => void;
  className?: string;
}) {
  return (
    <article className={cx(PLACE_GLASS, "w-[146px] p-1.5", actions ? "h-48" : "h-40", className)}>
      <Thumb src={info.thumb} />
      {/* Figma: title at 10,88, rating at 10,110, address at 10,132, actions at 8,156. */}
      <div className="flex flex-col px-1 pt-2">
        <Title info={info} onOpen={onOpen} />
        <div className="mt-1">
          <Meta info={info} />
        </div>
        <div className="mt-1.5">
          <Line info={info} />
        </div>
      </div>
      {actions && <ActionRow actions={actions} size="icon" placeName={info.name} className="mt-2 ms-0.5" />}
    </article>
  );
}

/* -------------------------------------------------------------------- pin */

export const PIN_HEIGHT = 35.3135;

/**
 * The callout's outline at a width: a 30px pill with a tail, its tip on the
 * place. At 43px it is the Figma vector exactly (tip 0.16px right of centre,
 * as drawn); wider pins stretch the straight run between the round ends.
 */
function pinPath(w: number) {
  const r = w - 15;
  const c = w / 2;
  return `M${r} 0C${r + 8.2843} 0 ${w} 6.71573 ${w} 15C${w} 23.2843 ${r + 8.2843} 30 ${r} 30H${c + 5.4697}L${c + 0.1572} ${PIN_HEIGHT}L${c - 5.1562} 30H15C6.71573 30 0 23.2843 0 15C0 6.71573 6.71573 0 15 0H${r}Z`;
}

/**
 * The map callout: a glass bubble with a tail, its tip on the place. Blue/100
 * at 42% over a 6px blur, a white gradient edge and two soft shadows (0 1 2 /
 * 8%, 0 4 16 / 9%), all from the Figma vector. The shadows sit in their own
 * SVG, knocked out of the shape, because a CSS filter on the button would
 * become a backdrop root and stop the blur. Hover and focus grow it by a
 * tenth from the tip of its tail, so it stays on its spot.
 *
 * 43px wide holds a rating ("4.5"); give prices and times a wider `width`.
 */
export function PlacePin({
  text,
  label,
  onPress,
  width = 43,
}: {
  text: ReactNode;
  label: string;
  onPress?: () => void;
  width?: number;
}) {
  const d = pinPath(width);
  const shadow = `bui-place-pin-shadow-${width}`;
  const edge = `bui-place-pin-edge-${width}`;
  const clip = `bui-place-pin-clip-${width}`;
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onPress}
      onPointerDown={(e) => e.stopPropagation()}
      className="group relative block cursor-pointer rounded-full outline-none transition-[scale] duration-200 ease-out hover:scale-110 focus-visible:scale-110 focus-visible:ring-2 focus-visible:ring-border-focus-ring motion-reduce:transition-none"
      style={{ width, height: PIN_HEIGHT, transformOrigin: `${width / 2 + 0.1572}px ${PIN_HEIGHT}px` }}
    >
      <svg
        width={width + 32}
        height={PIN_HEIGHT + 32}
        viewBox={`-16 -12 ${width + 32} ${PIN_HEIGHT + 32}`}
        className="pointer-events-none absolute -top-3 -left-4 overflow-visible"
        aria-hidden
      >
        <defs>
          <filter id={shadow} x="-16" y="-12" width={width + 32} height={PIN_HEIGHT + 32} filterUnits="userSpaceOnUse">
            <feGaussianBlur in="SourceAlpha" stdDeviation="1" result="b1" />
            <feOffset in="b1" dy="1" result="o1" />
            <feFlood floodOpacity="0.08" result="c1" />
            <feComposite in="c1" in2="o1" operator="in" result="s1" />
            <feGaussianBlur in="SourceAlpha" stdDeviation="8" result="b2" />
            <feOffset in="b2" dy="4" result="o2" />
            <feFlood floodOpacity="0.09" result="c2" />
            <feComposite in="c2" in2="o2" operator="in" result="s2" />
            <feMerge result="m">
              <feMergeNode in="s2" />
              <feMergeNode in="s1" />
            </feMerge>
            <feComposite in="m" in2="SourceAlpha" operator="out" />
          </filter>
        </defs>
        <path d={d} filter={`url(#${shadow})`} />
      </svg>
      <span
        className="absolute inset-0 bg-map-pin-background backdrop-blur-[6px] transition-[background-color] duration-150"
        style={{ clipPath: `path("${d}")` }}
        aria-hidden
      />
      <svg width={width} height={PIN_HEIGHT} viewBox={`0 0 ${width} ${PIN_HEIGHT}`} className="pointer-events-none absolute inset-0" aria-hidden>
        <defs>
          <linearGradient id={edge} x1="0" y1="0" x2={49.27 * (width / 43)} y2="20.79" gradientUnits="userSpaceOnUse">
            {/* The rim's light: 60% white in light, softer in dark (map-pin-edge). */}
            <stop style={{ stopColor: "var(--color-map-pin-edge)" }} />
            <stop offset="0.4393" stopColor="white" stopOpacity="0" />
            <stop offset="1" style={{ stopColor: "var(--color-map-pin-edge)" }} />
          </linearGradient>
          <clipPath id={clip}>
            <path d={d} />
          </clipPath>
        </defs>
        <path d={d} fill="none" stroke={`url(#${edge})`} strokeWidth="2" clipPath={`url(#${clip})`} />
      </svg>
      <span className="absolute inset-x-0 top-[5px] text-center text-body-medium whitespace-nowrap text-map-pin-foreground">{text}</span>
    </button>
  );
}
