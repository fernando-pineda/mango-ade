import { RiFileLine, RiPlayFill } from "@remixicon/react";
import { CloseButton } from "@/components/base/buttons/close-button";
import { cx } from "@/utils/cx";
import codeIcon from "./assets/plugin-codeblocks.svg";
import documentDarkIcon from "./assets/plugin-documents-dark.svg";
import documentIcon from "./assets/plugin-documents.svg";
import presentationIcon from "./assets/plugin-presentations.svg";
import spreadsheetIcon from "./assets/plugin-spreadsheets.svg";
import videoIcon from "./assets/plugin-videos.svg";

/**
 * Figma source: Board UI → "new composer with attachments" (node 4430:12544).
 *
 * The attachment tile and its types from the Composer Panel, without the
 * panel: the host composer keeps its own layout and feeds the tiles.
 */

export type ComposerAttachmentKind =
  | "image"
  | "document"
  | "spreadsheet"
  | "presentation"
  | "code"
  | "video"
  | "file";

export interface ComposerAttachment {
  id: string;
  name: string;
  kind: ComposerAttachmentKind;
  /** Thumbnail for image tiles, preview source for video tiles. */
  src?: string;
  /**
   * 0–100 draws the upload ring around the tile (the closed ring at 100);
   * leave it out once the file has landed, which also reveals the dismiss.
   */
  progress?: number;
}

const ATTACHMENT_ICONS: Record<
  "document" | "spreadsheet" | "presentation" | "code" | "video",
  { src: string; darkSrc?: string }
> = {
  document: { src: documentIcon, darkSrc: documentDarkIcon },
  spreadsheet: { src: spreadsheetIcon },
  presentation: { src: presentationIcon },
  code: { src: codeIcon },
  video: { src: videoIcon },
};

const TILE = 56;

/** Rounded-rect progress path beginning at top-center and running clockwise,
 *  the same trace the File Upload block draws around its drop zone. */
function ringPath(width: number, height: number, inset: number, radius: number) {
  const x0 = inset;
  const y0 = inset;
  const x1 = width - inset;
  const y1 = height - inset;
  const arc = (endX: number, endY: number) => `A ${radius} ${radius} 0 0 1 ${endX} ${endY}`;

  return [
    `M ${width / 2} ${y0}`,
    `H ${x1 - radius}`,
    arc(x1, y0 + radius),
    `V ${y1 - radius}`,
    arc(x1 - radius, y1),
    `H ${x0 + radius}`,
    arc(x0, y1 - radius),
    `V ${y0 + radius}`,
    arc(x0 + radius, y0),
    "Z",
  ].join(" ");
}

/* Centered on the tile's 1px border: a 2px stroke at inset 1 covers the
 * border and one pixel inside it, on the 12px radius (11 at that inset). */
const TILE_RING = ringPath(TILE, TILE, 1, 11);

export interface ComposerAttachmentTileProps {
  attachment: ComposerAttachment;
  /** Renders the dismiss in the top-right corner once the file has landed. */
  onRemove?: () => void;
  className?: string;
}

function TileGlyph({ attachment, inFlight }: { attachment: ComposerAttachment; inFlight: boolean }) {
  const dim = cx("transition-opacity duration-300 ease-out", inFlight && "opacity-60");
  const { kind, src, name } = attachment;
  if (kind === "image" && src) {
    return (
      <img
        src={src}
        alt={name}
        className={cx("absolute inset-0 size-full rounded-[11px] object-cover", dim)}
      />
    );
  }
  if (kind === "video" && src) {
    return (
      <span className={cx("absolute inset-0 overflow-hidden rounded-[11px]", dim)}>
        <video
          aria-label={name}
          className="size-full object-cover"
          muted
          playsInline
          preload="metadata"
          src={src}
        />
        <span className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/30 text-white">
          <RiPlayFill aria-hidden className="size-4" />
        </span>
      </span>
    );
  }
  const icon = kind === "image" || kind === "file" ? undefined : ATTACHMENT_ICONS[kind];
  return (
    <div className={dim}>
      {icon ? (
        <>
          <img
            src={icon.src}
            alt=""
            width={24}
            height={24}
            className={cx("absolute top-1 start-[3px] size-6", icon.darkSrc && "theme-asset-light")}
            aria-hidden
          />
          {icon.darkSrc && (
            <img
              src={icon.darkSrc}
              alt=""
              width={24}
              height={24}
              className="theme-asset-dark absolute top-1 start-[3px] size-6"
              aria-hidden
            />
          )}
        </>
      ) : (
        <RiFileLine
          aria-hidden
          className="absolute top-1 start-[3px] size-6 text-foreground-icon-secondary"
        />
      )}
      <span className="absolute top-9 start-1.5 max-w-[44px] truncate text-[9px] leading-[15px] font-medium tracking-[0.2px] text-text-secondary">
        {name}
      </span>
    </div>
  );
}

/**
 * One 56px tile: the thumbnail for images and videos, otherwise the 24px
 * plugin icon with the file name in 9px underneath. While `progress` is set
 * the content dims, the accent ring draws clockwise from the top, and a 9px
 * percentage (accent, white over a photo) sits top right on the icon's row;
 * at 100 the percentage blurs out as the dismiss blurs in on the same spot.
 */
export function ComposerAttachmentTile({
  attachment,
  onRemove,
  className,
}: ComposerAttachmentTileProps) {
  const { progress } = attachment;
  const inFlight = progress !== undefined;
  const preview = (attachment.kind === "image" || attachment.kind === "video") && !!attachment.src;

  return (
    <div
      title={attachment.name}
      data-attachment-kind={attachment.kind}
      className={cx(
        "relative size-14 shrink-0 rounded-xl border border-composer-panel-tile-border",
        className,
      )}
    >
      <TileGlyph attachment={attachment} inFlight={inFlight} />

      {/* Upload ring, over the border (the svg spans the border box). */}
      <svg
        aria-hidden
        viewBox={`0 0 ${TILE} ${TILE}`}
        className={cx(
          "pointer-events-none absolute -inset-px size-14 transition-opacity duration-300 ease-out",
          inFlight ? "opacity-100" : "opacity-0",
        )}
      >
        <path
          d={TILE_RING}
          fill="none"
          stroke="var(--color-accent-400)"
          strokeWidth={2}
          strokeLinecap="round"
          pathLength={100}
          strokeDasharray={`${inFlight ? (progress >= 100 ? 102 : progress) : 102} 200`}
          className="transition-[stroke-dasharray] duration-200 ease-linear"
        />
      </svg>

      <span
        aria-hidden
        className={cx(
          "absolute top-[3px] end-[3px] text-[9px] leading-4 font-medium tabular-nums",
          preview ? "text-white" : "text-accent-500",
          "transition-[opacity,filter] duration-300 ease-out",
          inFlight ? "opacity-100 blur-[0px]" : "pointer-events-none opacity-0 blur-[3px]",
        )}
      >
        {inFlight ? progress : 100}%
      </span>

      {onRemove && (
        <CloseButton
          size="2xs"
          aria-label={`Remove ${attachment.name}`}
          data-remove-attachment={attachment.name}
          disabled={inFlight}
          onClick={onRemove}
          className={cx(
            "absolute top-[3px] start-[35px] transition-[opacity,filter,color] duration-300 ease-out",
            inFlight ? "pointer-events-none opacity-0 blur-[3px]" : "opacity-100 blur-[0px]",
            preview
              ? "bg-white/50 text-white backdrop-blur-[2px] hover:text-white"
              : "bg-background-tertiary-default/50",
          )}
        />
      )}
    </div>
  );
}
