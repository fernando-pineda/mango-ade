import type { ReactNode } from "react"

import { useMediaUrl } from "./attachment-url"
import { BubbleTime } from "./chat-bubble"
import { stemNode, stemOf, type ParsedComment, type ParsedReview } from "./design-review-message"
import type { PartDto } from "./ipc"
import type { Owner } from "./tool-row"

type ImagePart = Extract<PartDto, { type: "image" }>

function imageFor(images: readonly ImagePart[], comment: ParsedComment): ImagePart | undefined {
  if (comment.shotNode === null) return undefined
  return images.find((part) => comment.shotStem !== null && part.name !== undefined && stemOf(part.name) === comment.shotStem) ?? images.find((part) => stemNode(part.name) === comment.shotNode)
}

function Capture({ owner, part }: { owner: Owner; part: ImagePart }) {
  const { url } = useMediaUrl(owner.place, owner.bot, part.attachmentId === undefined ? undefined : { type: "attachment", id: part.attachmentId, mimeType: part.mimeType, size: part.size ?? 0 })
  const src = part.attachmentId === undefined ? `data:${part.mimeType};base64,${part.data}` : url
  if (src === null) return <span aria-hidden className="block h-full w-8 animate-pulse bg-background-tertiary-default" />
  return <img alt="" className="h-full w-auto max-w-full object-fill" src={src} />
}

function Tile({ owner, comment, part }: { owner: Owner; comment: ParsedComment; part: ImagePart | undefined }) {
  if (part === undefined) {
    return (
      <span className="grid h-14 w-8 shrink-0 place-items-center rounded-md border border-dashed border-separator-border text-[9px] font-medium text-text-tertiary" data-review-tile="missing">
        N/A
      </span>
    )
  }
  const pinned = comment.pin !== null && comment.pin.nodeId === comment.shotNode ? comment.pin : null
  return (
    <span className="relative inline-flex h-14 w-fit max-w-20 shrink-0 overflow-hidden rounded-md border border-separator-border bg-background-secondary-default" data-review-tile="capture">
      <Capture owner={owner} part={part} />
      {pinned === null ? null : (
        <span
          className="absolute grid size-3.5 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full bg-accent-500 text-[8px] leading-none font-semibold text-text-white"
          data-review-pin=""
          style={{ left: `${String(pinned.xPct)}%`, top: `${String(pinned.yPct)}%` }}
        >
          {comment.number}
        </span>
      )}
    </span>
  )
}

function meta(comment: ParsedComment, hasImage: boolean, capped: boolean): string {
  const place = comment.pin === null ? comment.frames.map((frame) => frame.title).join(", ") : comment.pin.title
  const parts = [`#${String(comment.number)} ${place}`, comment.theme === "dark" ? "Dark" : "Light"]
  if (comment.pin !== null) parts.push(`${String(Math.round(comment.pin.xPct))}%, ${String(Math.round(comment.pin.yPct))}%`)
  if (!hasImage) parts.push(capped ? "no capture (cap 8)" : "no capture")
  return parts.join(" · ")
}

function Row({ owner, comment, images }: { owner: Owner; comment: ParsedComment; images: readonly ImagePart[] }) {
  const part = imageFor(images, comment)
  return (
    <li className="flex gap-3 px-3 py-2.5" data-review-comment={comment.number}>
      <Tile comment={comment} owner={owner} part={part} />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <p className="text-caption-1-medium text-text-tertiary [overflow-wrap:anywhere]">{meta(comment, part !== undefined, comment.capped)}</p>
        <p className="text-body-regular whitespace-pre-wrap text-text-primary [overflow-wrap:anywhere]">{comment.body}</p>
      </div>
    </li>
  )
}

function shotsLabel(review: ParsedReview): string | null {
  if (review.total === 0) return null
  if (review.total > review.attached) return `${String(review.attached)}/${String(review.total)} shots`
  return `${String(review.attached)} ${review.attached === 1 ? "frame" : "frames"}`
}

export function DesignReviewCard({ owner, review, parts, sentAtMs, children }: { owner: Owner; review: ParsedReview; parts: readonly PartDto[]; sentAtMs?: number; children?: ReactNode }) {
  const images = parts.filter((part) => part.type === "image")
  const label = shotsLabel(review)
  const [only] = review.comments
  return (
    <div className="group/message ms-auto flex w-full max-w-[min(100%,380px)] min-w-0 flex-col items-end gap-1" data-message="user" data-review-card="">
      <section className="flex w-full min-w-0 flex-col overflow-hidden rounded-2xl border border-separator-border bg-background-primary-default shadow-card">
        <header className="flex items-center gap-2 border-b border-separator-border bg-background-secondary-default px-3 py-2">
          <span aria-hidden className="size-2 shrink-0 rounded-full bg-accent-500" />
          <h3 className="min-w-0 flex-1 truncate text-caption-1-medium text-text-primary">
            Design review · {review.batch || only === undefined ? `${String(review.comments.length)} updates` : `#${String(only.number)}`}
          </h3>
          {label === null ? null : <span className="shrink-0 text-caption-1-regular text-text-tertiary tabular-nums">{label}</span>}
        </header>
        <ol className="max-h-[240px] divide-y divide-separator-border overflow-y-auto" data-review-list="">
          {review.comments.map((comment) => (
            <Row key={comment.number} comment={comment} images={images} owner={owner} />
          ))}
        </ol>
        <footer className="flex items-center gap-2 border-t border-separator-border px-3 py-1.5">
          <span className="min-w-0 flex-1 truncate text-caption-1-regular text-text-secondary">{review.journey.title}</span>
          <BubbleTime sentAtMs={sentAtMs} />
        </footer>
      </section>
      {children}
    </div>
  )
}
