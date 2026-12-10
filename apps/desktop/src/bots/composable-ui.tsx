import {
  RiAlertLine,
  RiCheckboxCircleLine,
  RiErrorWarningLine,
  RiImageLine,
  RiInformationLine,
  RiLightbulbLine,
  type RemixiconComponentType,
} from "@remixicon/react"
import { useState, type ReactNode } from "react"

import { Chip, type ChipColor } from "@/components/base/badges/chip"
import { Carousel, CarouselItem } from "@/components/base/carousel/carousel"
import { Modal, ModalBody, ModalHeader } from "@/components/base/modal/modal"
import { Table, TableBody, TableCell, TableColumn, TableHeader, TableRow } from "@/components/base/table/table"
import { NoticeCard, type NoticeTone } from "@/components/notice-card"
import type { PlaceId } from "@/lib/ipc"

import { useMediaUrl } from "./attachment-url"
import type { MediaSource, Tone, UiComponent, UiMedia } from "./ipc"

type MediaOwner = { place: PlaceId; bot: number }

const CHIP_TONES: Record<Tone, ChipColor> = {
  neutral: "neutral",
  info: "blue",
  success: "lime",
  warning: "yellow",
  danger: "rose",
}

const NOTICE_TONES: Record<Tone, { tone: NoticeTone; icon: RemixiconComponentType }> = {
  neutral: { tone: "neutral", icon: RiLightbulbLine },
  info: { tone: "information", icon: RiInformationLine },
  success: { tone: "success", icon: RiCheckboxCircleLine },
  warning: { tone: "warning", icon: RiAlertLine },
  danger: { tone: "error", icon: RiErrorWarningLine },
}

function Frame({ kind, title, caption, children }: { kind?: UiComponent["kind"]; title?: string; caption?: string; children: ReactNode }) {
  return (
    <figure className="flex max-w-full min-w-0 flex-col gap-2" data-ui={kind}>
      {title === undefined ? null : <figcaption className="text-body-2-medium text-text-primary">{title}</figcaption>}
      <div className="overflow-hidden rounded-2xl border border-separator-border bg-background-primary-default shadow-card">{children}</div>
      {caption === undefined ? null : <p className="text-caption-1-regular text-text-secondary">{caption}</p>}
    </figure>
  )
}

function MediaPlaceholder({ failed, alt }: { failed: boolean; alt: string }) {
  return (
    <div
      aria-label={alt}
      className="flex aspect-video w-full items-center justify-center gap-2 bg-background-tertiary-default text-caption-1-regular text-text-tertiary"
      data-media-state={failed ? "failed" : "loading"}
      role="img"
    >
      <RiImageLine aria-hidden className="size-4" />
      {failed ? "Could not load this media" : "Loading…"}
    </div>
  )
}

function ImageView({ owner, media }: { owner: MediaOwner; media: UiMedia }) {
  const { url, failed } = useMediaUrl(owner.place, owner.bot, media.source)
  const [open, setOpen] = useState(false)
  if (url === null) return <MediaPlaceholder alt={media.alt} failed={failed} />
  return (
    <>
      <button
        aria-label={`Inspect ${media.alt}`}
        className="block w-full cursor-zoom-in outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring"
        data-ui-image=""
        type="button"
        onClick={() => {
          setOpen(true)
        }}
      >
        <img alt={media.alt} className="block max-h-96 w-full object-contain" loading="lazy" src={url} />
      </button>
      {open ? (
        <Modal aria-label={media.title ?? media.alt} isOpen size="xl" onOpenChange={setOpen}>
          <ModalHeader description={media.caption} title={media.title ?? media.alt} />
          <ModalBody>
            <img alt={media.alt} className="max-h-[70dvh] w-full rounded-xl object-contain" src={url} />
          </ModalBody>
        </Modal>
      ) : null}
    </>
  )
}

function VideoView({ owner, media, poster }: { owner: MediaOwner; media: UiMedia; poster?: MediaSource }) {
  const { url, failed } = useMediaUrl(owner.place, owner.bot, media.source)
  const posterUrl = useMediaUrl(owner.place, owner.bot, poster).url
  if (url === null) return <MediaPlaceholder alt={media.alt} failed={failed} />
  return (
    <video
      aria-label={media.alt}
      className="block max-h-96 w-full bg-background-tertiary-default"
      controls
      data-ui-video=""
      playsInline
      poster={posterUrl ?? undefined}
      preload="metadata"
      src={url}
    />
  )
}

function MediaView({ owner, media }: { owner: MediaOwner; media: UiMedia }) {
  return media.kind === "video" ? <VideoView media={media} owner={owner} /> : <ImageView media={media} owner={owner} />
}

function Metrics({ title, items }: Extract<UiComponent, { kind: "metrics" }>) {
  return (
    <section className="flex min-w-0 flex-col gap-2" data-ui="metrics">
      {title === undefined ? null : <h3 className="text-body-2-medium text-text-primary">{title}</h3>}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        {items.map((item, index) => (
          <div key={`${item.label}-${String(index)}`} className="flex min-w-0 flex-col gap-0.5 rounded-2xl bg-background-secondary-default p-3" data-metric={item.label}>
            <p className="truncate text-body-2-medium text-text-secondary">{item.label}</p>
            <div className="flex flex-wrap items-center gap-2">
              <p className="min-w-0 text-title-3-medium text-text-primary tabular-nums [overflow-wrap:anywhere]">{item.value}</p>
              {item.delta === undefined ? null : (
                <Chip color={CHIP_TONES[item.tone ?? "neutral"]} variant="caption">
                  {item.delta}
                </Chip>
              )}
            </div>
          </div>
        ))}
      </div>
    </section>
  )
}

function DataTable({ title, columns, rows }: Extract<UiComponent, { kind: "table" }>) {
  return (
    <section className="flex min-w-0 flex-col gap-2" data-ui="table">
      {title === undefined ? null : <h3 className="text-body-2-medium text-text-primary">{title}</h3>}
      <div className="max-w-full overflow-x-auto rounded-2xl border border-separator-border bg-background-primary-default">
        <Table aria-label={title ?? "Table"} size="sm">
          <TableHeader>
            {columns.map((column, index) => (
              <TableColumn key={`${column}-${String(index)}`} isRowHeader={index === 0}>
                {column}
              </TableColumn>
            ))}
          </TableHeader>
          <TableBody>
            {rows.map((row, rowIndex) => (
              <TableRow key={String(rowIndex)}>
                {columns.map((column, index) => (
                  <TableCell key={`${column}-${String(index)}`}>{row[index] ?? ""}</TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </section>
  )
}

function Callout({ tone, title, body }: Extract<UiComponent, { kind: "callout" }>) {
  const look = NOTICE_TONES[tone]
  return (
    <NoticeCard
      className="shadow-card"
      data-ui="callout"
      data-ui-tone={tone}
      description={<span className="whitespace-pre-wrap [overflow-wrap:anywhere]">{body}</span>}
      icon={look.icon}
      title={title}
      tone={look.tone}
    />
  )
}

export function ComposableUi({ place, bot, component }: MediaOwner & { component: UiComponent }) {
  const owner = { place, bot }
  switch (component.kind) {
    case "image":
      return (
        <Frame caption={component.media.caption} kind="image" title={component.media.title}>
          <MediaView media={component.media} owner={owner} />
        </Frame>
      )
    case "video":
      return (
        <Frame caption={component.media.caption} kind="video" title={component.media.title}>
          <VideoView media={component.media} owner={owner} poster={component.poster} />
        </Frame>
      )
    case "carousel":
      return (
        <section className="flex min-w-0 flex-col gap-2" data-ui="carousel">
          {component.title === undefined ? null : <h3 className="text-body-2-medium text-text-primary">{component.title}</h3>}
          <Carousel aria-label={component.title ?? "Gallery"} gap={12} showArrows={component.items.length > 1}>
            {component.items.map((media, index) => (
              <CarouselItem key={String(index)}>
                <Frame caption={media.caption} title={media.title}>
                  <MediaView media={media} owner={owner} />
                </Frame>
              </CarouselItem>
            ))}
          </Carousel>
        </section>
      )
    case "metrics":
      return <Metrics {...component} />
    case "table":
      return <DataTable {...component} />
    case "callout":
      return <Callout {...component} />
  }
}
