"use client";

import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { Focusable } from "react-aria-components";
import {
  RiBookmarkFill,
  RiBookmarkLine,
  RiCheckLine,
  RiCloseLine,
  RiFileCopyLine,
  RiMapPinLine,
  RiStopCircleLine,
  RiThumbDownFill,
  RiThumbDownLine,
  RiThumbUpFill,
  RiThumbUpLine,
  RiVolumeUpLine,
} from "@remixicon/react";
import { ScrollFade, useScrollFade } from "@/components/foundations/scroll-fade/scroll-fade";
import { Tooltip, TooltipTrigger } from "@/components/base/tooltip/tooltip";
import { cx } from "@/utils/cx";
import { GlassIconButton } from "./glass-icon-button";
import { ActionRow, RatingStars, type PlaceAction, type PlaceIcon } from "./place-ui";
import { useDragScroll } from "./use-drag-scroll";

/**
 * The places widgets' detail panel kit. `PlaceDetailPanel` is the frame (the
 * 439px radius-32 panel, its scroll region and fade, the photo gallery, the
 * bookmark and close buttons, the feedback row); the sections inside are the
 * vertical's own, built from the parts here.
 */

export interface PlaceSource {
  name: string;
  favicon: string;
}

export interface PlacePhoto {
  src: string;
  alt: string;
}

/** A sourced summary with one bold run: `before`, then `lead` in bold, then `body`. */
export interface PlaceNote {
  before?: string;
  lead: string;
  body: string;
  source: PlaceSource;
  /** Overrides the source's name on the chip ("Michelin Guide 2026"). */
  label?: string;
}

export interface PlaceReview {
  text: string;
  rating: number;
  source: PlaceSource;
}

/** What the widget hands its vertical's panel. */
export interface PlacePanelSlot {
  saved: boolean;
  onSavedChange: (saved: boolean) => void;
  onClose: () => void;
  /** Off inside a scaled preview, where the glass cannot refract. */
  refract: boolean;
  className?: string;
}

/* ------------------------------------------------------------------ bits */

export function SourceChip({ source, label }: { source: PlaceSource; label?: string }) {
  return (
    <span className="inline-flex h-[26px] shrink-0 items-center gap-1.5 rounded-[20px] bg-map-panel-well px-2 pt-[3px] pb-[5px]">
      <img src={source.favicon} alt="" className="size-4 shrink-0 rounded-[3px]" />
      <span className="text-body-2-medium whitespace-nowrap text-text-primary">{label ?? source.name}</span>
    </span>
  );
}

/**
 * A bordered summary card: the text with its bold run, then where it came
 * from. Figma: 126px tall with the chip 84px down inside the border, so a
 * two-line note keeps its chip where a three-line one has it; longer text
 * grows the card.
 */
export function NoteCard({ note }: { note: PlaceNote }) {
  return (
    <div className="flex min-h-[126px] flex-col items-start justify-between gap-2.5 rounded-2-5xl border border-map-panel-border p-3.5">
      <p className="text-body-medium text-text-primary/79">
        {note.before}
        <span className="font-semibold">{note.lead}</span>
        {note.body}
      </p>
      <SourceChip source={note.source} label={note.label} />
    </div>
  );
}

export function NoteList({ notes, className }: { notes: PlaceNote[]; className?: string }) {
  return (
    <div className={cx("mt-3 flex flex-col gap-3 px-5", className)}>
      {notes.map((note, i) => (
        <NoteCard key={i} note={note} />
      ))}
    </div>
  );
}

/** A 96px tile in the facts grid; `accent` is the blue call to action, a link or a button. */
export function InfoCell({
  icon: Icon,
  title,
  detail,
  href,
  onPress,
  accent = false,
}: {
  icon: PlaceIcon;
  title: string;
  detail: string;
  href?: string;
  onPress?: () => void;
  accent?: boolean;
}) {
  const body = (
    <>
      <Icon className={cx("size-6 shrink-0", accent ? "text-text-white" : "text-foreground-icon-primary")} aria-hidden />
      <span className="flex min-w-0 max-w-full flex-col">
        <span className={cx("truncate text-body-medium", accent ? "text-text-white" : "text-text-primary/79")}>{title}</span>
        <span className={cx("truncate text-body-medium", accent ? "text-text-white/51" : "text-text-secondary")}>{detail}</span>
      </span>
    </>
  );
  const className = cx(
    "relative flex h-24 min-w-0 flex-col items-start gap-2 overflow-hidden rounded-[14px] p-3 text-start",
    accent ? "bg-button-primary" : "bg-background-primary-default",
  );
  const interactive = "button-press-motion cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring";
  if (href) {
    return (
      <a href={href} target="_blank" rel="noreferrer" className={cx(className, interactive)}>
        <span className="relative flex max-w-full flex-col items-start gap-2">{body}</span>
      </a>
    );
  }
  if (onPress) {
    return (
      <button type="button" onClick={onPress} className={cx(className, interactive)}>
        <span className="relative flex max-w-full flex-col items-start gap-2">{body}</span>
      </button>
    );
  }
  return <div className={className}>{body}</div>;
}

/** The 2×2 facts grid on the panel's well. */
export function InfoGrid({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={cx("mx-5 mt-4 grid grid-cols-2 gap-1.5 rounded-2-5xl bg-map-panel-well p-1.5", className)}>
      {children}
    </div>
  );
}

/** A 32px round action under the answer, named on hover and focus. */
/** Icon swaps crossfade as the docs' copy button does: each glyph blurs, scales and fades. */
const GLYPH = "absolute size-[18px] text-foreground-icon-primary transition-all duration-200 ease-out";
const GLYPH_SHOWN = "scale-100 opacity-100 blur-0";
const GLYPH_HIDDEN = "scale-75 opacity-0 blur-[2px]";

function FeedbackAction({
  icon: Icon,
  activeIcon: ActiveIcon,
  active = false,
  label,
  pressed,
  flash,
  onPress,
}: {
  icon: PlaceIcon;
  /** The glyph it turns into while `active`: a check once copied, a filled thumb, a stop. */
  activeIcon: PlaceIcon;
  active?: boolean;
  label: string;
  pressed?: boolean;
  /** A word back after a press, held open in the tooltip for a moment. */
  flash?: string;
  onPress: () => void;
}) {
  // Controlled, so a press can answer in the tooltip (React Aria closes it on
  // press) and it then goes on its own, even with the pointer still over it.
  const [hoverOpen, setHoverOpen] = useState(false);
  return (
    <TooltipTrigger delay={200} isOpen={flash ? true : hoverOpen} onOpenChange={setHoverOpen}>
      <Focusable>
        <button
          type="button"
          aria-label={label}
          aria-pressed={pressed}
          onClick={onPress}
          className="button-press-motion flex size-8 cursor-pointer items-center justify-center rounded-full border border-map-panel-border bg-background-primary-default shadow-xs outline-none hover:bg-background-primary-hover focus-visible:ring-2 focus-visible:ring-border-focus-ring"
        >
          <span className="relative flex size-[18px] items-center justify-center">
            <Icon className={cx(GLYPH, active ? GLYPH_HIDDEN : GLYPH_SHOWN)} aria-hidden />
            <ActiveIcon className={cx(GLYPH, active ? GLYPH_SHOWN : GLYPH_HIDDEN)} aria-hidden />
          </span>
        </button>
      </Focusable>
      <Tooltip size="sm">{flash ?? label}</Tooltip>
    </TooltipTrigger>
  );
}

/**
 * The answer's actions. Copy puts its text on the clipboard (the icon turns
 * to a check a moment); the thumbs rate it, one at a time, pressed again to
 * take it back; Read aloud speaks it in the browser's own voice and stops
 * on a second press, on another place or on closing. Each press answers in
 * its tooltip for a moment. The text is the panel's headings and paragraphs,
 * outside its buttons.
 */
function FeedbackRow({ contentRef }: { contentRef: RefObject<HTMLDivElement | null> }) {
  const [rating, setRating] = useState<"good" | "bad" | null>(null);
  const [reading, setReading] = useState(false);
  const [flash, setFlash] = useState<{ action: "copy" | "good" | "bad" | "read"; text: string } | null>(null);
  const flashTimer = useRef<number | null>(null);
  const utteranceRef = useRef<SpeechSynthesisUtterance | null>(null);
  const copied = flash?.action === "copy";

  useEffect(
    () => () => {
      if (flashTimer.current) window.clearTimeout(flashTimer.current);
      if (utteranceRef.current) window.speechSynthesis?.cancel();
    },
    [],
  );

  const say = (action: "copy" | "good" | "bad" | "read", text: string) => {
    setFlash({ action, text });
    if (flashTimer.current) window.clearTimeout(flashTimer.current);
    flashTimer.current = window.setTimeout(() => setFlash(null), 1600);
  };
  const flashFor = (action: "copy" | "good" | "bad" | "read") => (flash?.action === action ? flash.text : undefined);

  const answerText = () =>
    [...(contentRef.current?.querySelectorAll("h1, h2, h3, p") ?? [])]
      .filter((el) => !el.closest("button, [aria-hidden='true']"))
      .map((el) => el.textContent?.trim() ?? "")
      .filter(Boolean)
      .join("\n");

  const copy = () => {
    navigator.clipboard?.writeText(answerText())?.catch(() => {});
    say("copy", "Copied");
  };
  const rate = (pick: "good" | "bad") => {
    const next = rating === pick ? null : pick;
    setRating(next);
    say(pick, next === null ? "Feedback removed" : pick === "good" ? "Thanks for the feedback" : "Thanks, noted for next time");
  };

  const readAloud = () => {
    const synth = window.speechSynthesis;
    if (!synth) return;
    synth.cancel();
    if (reading) {
      utteranceRef.current = null;
      setReading(false);
      say("read", "Stopped");
      return;
    }
    const utterance = new SpeechSynthesisUtterance(answerText());
    utterance.lang = "en-GB";
    // A cancelled utterance still ends: only the one playing now clears the state.
    const done = () => {
      if (utteranceRef.current !== utterance) return;
      utteranceRef.current = null;
      setReading(false);
    };
    utterance.onend = done;
    utterance.onerror = done;
    utteranceRef.current = utterance;
    synth.speak(utterance);
    setReading(true);
    say("read", "Reading aloud");
  };

  return (
    <div className="mt-3 flex items-center gap-1.5 px-5">
      <FeedbackAction icon={RiFileCopyLine} activeIcon={RiCheckLine} active={copied} label="Copy" flash={flashFor("copy")} onPress={copy} />
      <FeedbackAction
        icon={RiThumbUpLine}
        activeIcon={RiThumbUpFill}
        active={rating === "good"}
        label="Good response"
        pressed={rating === "good"}
        flash={flashFor("good")}
        onPress={() => rate("good")}
      />
      <FeedbackAction
        icon={RiThumbDownLine}
        activeIcon={RiThumbDownFill}
        active={rating === "bad"}
        label="Bad response"
        pressed={rating === "bad"}
        flash={flashFor("bad")}
        onPress={() => rate("bad")}
      />
      <FeedbackAction
        icon={RiVolumeUpLine}
        activeIcon={RiStopCircleLine}
        active={reading}
        label={reading ? "Stop reading" : "Read aloud"}
        pressed={reading}
        flash={flashFor("read")}
        onPress={readAloud}
      />
    </div>
  );
}

export function SectionTitle({ children, className }: { children: ReactNode; className?: string }) {
  return <h3 className={cx("px-5 text-title-3-medium text-text-primary", className)}>{children}</h3>;
}

/** A titled block: 20px above, the title 10px over its content. */
export function PanelSection({ title, children, className }: { title: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cx("mt-5 flex flex-col gap-2.5", className)}>
      <SectionTitle>{title}</SectionTitle>
      {children}
    </section>
  );
}

/** A horizontal strip that scrolls on its own, flush with the panel's right edge; a mouse can drag it too. */
export function Strip({ children, label, className }: { children: ReactNode; label: string; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useDragScroll(ref);
  return (
    <div
      ref={ref}
      role="list"
      aria-label={label}
      className={cx(
        "flex snap-x snap-mandatory scroll-ps-5 gap-3 overflow-x-auto overscroll-x-contain px-5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
        className,
      )}
    >
      {children}
    </div>
  );
}

/** "What people say": 244×184 review cards, the source chip and the stars at the foot. */
export function ReviewStrip({ reviews, title = "What people say" }: { reviews: PlaceReview[]; title?: string }) {
  return (
    <PanelSection title={title}>
      <Strip label="Reviews">
        {reviews.map((review, i) => (
          <div
            key={i}
            role="listitem"
            className="flex h-[184px] w-[244px] shrink-0 snap-start flex-col justify-between rounded-2-5xl border border-map-panel-border p-3.5 pe-3 pb-[13px]"
          >
            <p className="line-clamp-6 text-body-medium text-text-primary/79">{review.text}</p>
            {/* Figma: the chip at 15,144 and the stars at 128,145, a pixel below its top. */}
            <div className="flex items-start gap-[5px]">
              <SourceChip source={review.source} />
              <RatingStars rating={review.rating} tone="ink" className="mt-px" />
            </div>
          </div>
        ))}
      </Strip>
    </PanelSection>
  );
}

/** A strip of 150px square photos: dishes, rooms, exhibits. */
export function PhotoStrip({ title, label, photos }: { title: ReactNode; label: string; photos: PlacePhoto[] }) {
  return (
    <PanelSection title={title}>
      <Strip label={label}>
        {photos.map((photo) => (
          <img
            key={photo.src}
            role="listitem"
            src={photo.src}
            alt={photo.alt}
            draggable={false}
            className="size-[150px] shrink-0 snap-start rounded-[20px] object-cover"
          />
        ))}
      </Strip>
    </PanelSection>
  );
}

/**
 * The cover: the place's photos side by side, swiped, scrolled or dragged sideways,
 * with a frosted pager. Figma: 419×308 at 10,10, radius 22 (the panel's 32
 * less its 10px inset); the pager is a pill 8px off the bottom, white at 30%
 * over a 4px blur, 6px dots 10px apart, the current one solid and the rest at
 * 40%. White in both themes: it sits on the photo, not the panel.
 */
function HeroGallery({ name, photos }: { name: string; photos: PlacePhoto[] }) {
  const reduceMotion = useReducedMotion();
  const trackRef = useRef<HTMLDivElement>(null);
  const [index, setIndex] = useState(0);
  const count = photos.length;
  // Press and drag with a mouse turns the photos, one a drag, like a swipe.
  useDragScroll(trackRef, { paged: true });

  const onScroll = () => {
    const el = trackRef.current;
    if (el && el.clientWidth > 0) setIndex(Math.round(Math.abs(el.scrollLeft) / el.clientWidth));
  };
  const go = (i: number) => {
    const el = trackRef.current;
    if (!el) return;
    // scrollLeft runs negative in right-to-left layouts.
    const sign = getComputedStyle(el).direction === "rtl" ? -1 : 1;
    el.scrollTo({ left: sign * i * el.clientWidth, behavior: reduceMotion ? "auto" : "smooth" });
  };

  return (
    <div className="relative m-2.5 h-[308px] overflow-hidden rounded-[22px] bg-map-panel-well">
      <div
        ref={trackRef}
        onScroll={onScroll}
        role="group"
        aria-roledescription="carousel"
        aria-label={`${name} photos`}
        className="flex size-full snap-x snap-mandatory overflow-x-auto overscroll-x-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {photos.map((photo, i) => (
          <img
            key={photo.src}
            src={photo.src}
            alt={photo.alt}
            aria-hidden={i !== index}
            draggable={false}
            loading={i === 0 ? undefined : "lazy"}
            className="size-full shrink-0 snap-start snap-always object-cover"
          />
        ))}
      </div>
      {count > 1 && (
        <div className="absolute bottom-2 left-1/2 flex h-[18px] -translate-x-1/2 items-center rounded-full bg-white/30 px-1 backdrop-blur-[4px]">
          {photos.map((photo, i) => (
            <button
              key={photo.src}
              type="button"
              aria-label={`Photo ${i + 1} of ${count}`}
              aria-current={i === index}
              onClick={() => go(i)}
              className="group flex h-full w-2.5 cursor-pointer items-center justify-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring"
            >
              <span
                className={cx(
                  "size-1.5 rounded-full bg-white transition-opacity duration-200",
                  i === index ? "opacity-100" : "opacity-40 group-hover:opacity-70",
                )}
              />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * The block under the cover: name, rating (or a `subtitle` in its place),
 * address, the 36px action row and the description.
 */
export function PlaceHeader({
  name,
  rating,
  reviewCount,
  subtitle,
  address,
  addressIcon: AddressIcon = RiMapPinLine,
  actions,
  description,
}: {
  name: string;
  rating?: number;
  reviewCount?: number;
  /** Shown instead of the rating line, for places without one. */
  subtitle?: ReactNode;
  address: string;
  addressIcon?: PlaceIcon;
  actions: PlaceAction[];
  description: ReactNode;
}) {
  return (
    <div className="flex flex-col px-5 pt-1.5">
      <h2 className="text-title-1-medium text-text-primary">{name}</h2>
      {rating !== undefined ? (
        <div className="mt-1 flex items-center gap-1">
          <p className="text-body-medium text-text-secondary">
            {rating}
            {reviewCount !== undefined && ` (${reviewCount.toLocaleString("en-GB")})`}
          </p>
          <RatingStars rating={rating} />
        </div>
      ) : (
        subtitle && <div className="mt-1 text-body-medium text-text-secondary">{subtitle}</div>
      )}
      <div className="mt-2 -ms-px flex min-w-0 items-center gap-0.5">
        <AddressIcon className="size-[18px] shrink-0 text-foreground-icon-secondary" aria-hidden />
        <p className="truncate text-body-regular text-text-secondary">{address}</p>
      </div>
      <ActionRow actions={actions} size="md" className="mt-3.5" />
      <p className="mt-4 text-body-medium leading-[22px] text-text-primary/79">{description}</p>
    </div>
  );
}

/* ----------------------------------------------------------------- panel */

/**
 * The detail panel: 439px, radius 32, inset 12 from the stage. Its content
 * scrolls inside with the progressive top fade; switching places cross-fades
 * the content and returns to the top. Bookmark and close sit over the
 * cover's corner (Figma: 32px glass buttons at 347,20 and 387,20), outside
 * the scroll region, so they stay in reach as the panel scrolls. The
 * vertical's sections go in `children`, between the cover and the feedback
 * row.
 */
export function PlaceDetailPanel({
  placeId,
  name,
  photos,
  saved = false,
  onSavedChange,
  onClose,
  refract = true,
  className,
  children,
}: {
  placeId: string;
  name: string;
  photos: PlacePhoto[];
  saved?: boolean;
  onSavedChange?: (saved: boolean) => void;
  /** Shows the close button. */
  onClose?: () => void;
  refract?: boolean;
  className?: string;
  children: ReactNode;
}) {
  const fade = useScrollFade();
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const { reset } = fade;

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: 0 });
    reset();
  }, [placeId, reset]);

  return (
    <aside
      aria-label={`${name} details`}
      className={cx(
        "relative flex flex-col overflow-hidden rounded-4xl bg-map-panel-background shadow-[0_1px_1px_0_rgb(0_0_0/0.02),0_4px_4px_0_rgb(0_0_0/0.02)]",
        className,
      )}
    >
      <div
        ref={scrollRef}
        onScroll={fade.onScroll}
        data-place-panel-scroll
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        <AnimatePresence mode="wait" initial={false}>
          <motion.div
            key={placeId}
            initial={{ opacity: 0, filter: "blur(6px)" }}
            animate={{ opacity: 1, filter: "blur(0px)", transitionEnd: { filter: "none" } }}
            exit={{ opacity: 0, filter: "blur(6px)" }}
            transition={{ duration: 0.22, ease: [0.25, 0.1, 0.25, 1] }}
          >
            <div ref={contentRef} className="flex flex-col pb-5">
              <HeroGallery name={name} photos={photos} />
              {children}
              <FeedbackRow contentRef={contentRef} />
            </div>
          </motion.div>
        </AnimatePresence>
      </div>
      <ScrollFade progress={fade.progress} surfaceClassName="from-map-panel-background" />
      <div className="absolute top-5 end-5 z-20 flex gap-2">
        <GlassIconButton label="Save" pressed={saved} fill={0.8} refract={refract} onPress={() => onSavedChange?.(!saved)}>
          {saved ? <RiBookmarkFill className="size-[18px]" aria-hidden /> : <RiBookmarkLine className="size-[18px]" aria-hidden />}
        </GlassIconButton>
        {onClose && (
          <GlassIconButton label="Close details" fill={0.8} refract={refract} onPress={onClose}>
            <RiCloseLine className="size-[18px]" aria-hidden />
          </GlassIconButton>
        )}
      </div>
    </aside>
  );
}
