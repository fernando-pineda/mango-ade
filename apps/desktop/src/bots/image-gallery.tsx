import { RiDeleteBinFill, RiDeleteBinLine, RiDownload2Line, RiGalleryLine, RiSparkling2Line } from "@remixicon/react"
import { useEffect, useMemo, useState, type SyntheticEvent } from "react"

import { Button } from "@/components/base/buttons/button"
import { CloseButton } from "@/components/base/buttons/close-button"
import { cx } from "@/utils/cx"

import { deleteGeneration, downloadGeneration, generatePrompt, sendImagePrompt } from "./generation-actions"
import { loadGallery, useGallery } from "./generations"
import { GenerationImage, ImageLightbox, ratioOf, useConfirm, useVisible, type GenerationOwner } from "./image-generation-ui"
import type { GenerationDto, Provider } from "./ipc"

type Placed = { generation: GenerationDto; order: number }

export function distribute(items: readonly GenerationDto[], columns: number): Placed[][] {
  const lanes: Placed[][] = Array.from({ length: columns }, () => [])
  const heights: number[] = Array.from({ length: columns }, () => 0)
  items.forEach((generation, order) => {
    const shortest = heights.indexOf(Math.min(...heights))
    lanes[shortest]?.push({ generation, order })
    heights[shortest] = (heights[shortest] ?? 0) + 1 / ratioOf(generation)
  })
  return lanes
}

export function capabilityNote(provider: Provider | undefined): string {
  if (provider === undefined) return "Images this agent makes with its tools land here."
  return provider.imageGeneration
    ? `${provider.label} ships an image tool; whether it works depends on its account and models.`
    : `${provider.label} has no built-in image tool; it can use image tools from its MCP servers.`
}

function Tile({ owner, placed, onOpen }: { owner: GenerationOwner; placed: Placed; onOpen: () => void }) {
  const { generation, order } = placed
  const [ref, visible] = useVisible<HTMLElement>()
  const [armed, confirm] = useConfirm()
  const done = generation.status === "done"
  const name = generation.prompt === "" ? "image" : generation.prompt
  return (
    <figure
      ref={ref}
      className="image-generation-rise group relative overflow-hidden rounded-[10px] bg-background-secondary-default"
      data-gallery-tile={generation.status}
      style={{ aspectRatio: String(ratioOf(generation)), animationDelay: `${String(Math.min(order, 12) * 40)}ms` }}
    >
      {visible ? <GenerationImage compact generation={generation} owner={owner} /> : null}
      <button
        aria-label={`Open ${name}`}
        className="absolute inset-0 cursor-zoom-in outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-border-focus-ring"
        type="button"
        onClick={onOpen}
      />
      <div className="pointer-events-none absolute inset-0 flex flex-col justify-between bg-linear-to-b from-neutral-950/40 via-transparent to-neutral-950/55 p-1.5 opacity-0 transition-opacity duration-200 ease-out group-focus-within:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100">
        <span className="pointer-events-auto flex justify-end gap-1">
          {done ? (
            <button
              aria-label={`Download ${name}`}
              className="flex cursor-pointer items-center rounded-md bg-neutral-950/60 p-1 transition-colors hover:bg-neutral-950/80"
              type="button"
              onClick={() => void downloadGeneration(owner.place, owner.bot, generation)}
            >
              <RiDownload2Line aria-hidden className="size-3.5 text-white" />
            </button>
          ) : null}
          {generation.status === "generating" ? null : (
            <button
              aria-label={armed ? `Confirm delete ${name}` : `Delete ${name}`}
              aria-pressed={armed}
              className="flex cursor-pointer items-center gap-1 rounded-md bg-neutral-950/60 p-1 text-caption-2-regular text-white transition-colors hover:bg-neutral-950/80"
              type="button"
              onClick={() => {
                confirm(() => void deleteGeneration(owner.place, owner.bot, generation))
              }}
            >
              {armed ? <RiDeleteBinFill aria-hidden className="size-3.5" /> : <RiDeleteBinLine aria-hidden className="size-3.5" />}
              {armed ? <span className="pr-0.5">Delete?</span> : null}
            </button>
          )}
        </span>
        <figcaption className="line-clamp-2 px-0.5 text-caption-2-regular text-white [overflow-wrap:anywhere]">{generation.prompt}</figcaption>
      </div>
    </figure>
  )
}

export function ImageGallery({
  owner,
  provider,
  columns,
  disabled = false,
  onClose,
}: {
  owner: GenerationOwner
  provider: Provider | undefined
  columns: number
  disabled?: boolean
  onClose: () => void
}) {
  const gallery = useGallery(owner.place, owner.bot)
  const [prompt, setPrompt] = useState("")
  const [selected, setSelected] = useState<number | null>(null)
  useEffect(() => {
    void loadGallery(owner.place, owner.bot)
  }, [owner.place, owner.bot])
  const items = useMemo(() => gallery?.items ?? [], [gallery])
  const lanes = useMemo(() => distribute(items, columns), [items, columns])
  const open = items.find((item) => item.id === selected) ?? null
  const submit = (event: SyntheticEvent) => {
    event.preventDefault()
    const text = prompt.trim()
    if (text === "" || disabled) return
    setPrompt("")
    void sendImagePrompt(owner.place, owner.bot, generatePrompt(text))
  }
  return (
    <div className="flex h-full min-h-0 flex-col bg-background-full" data-image-gallery="">
      <header className="flex shrink-0 items-center gap-2 px-4 pt-3">
        <RiGalleryLine aria-hidden className="size-[18px] shrink-0 text-foreground-icon-secondary" />
        <h2 className="min-w-0 flex-1 truncate text-body-medium text-text-primary">
          Images
          {items.length > 0 ? <span className="text-text-tertiary"> · {items.length}</span> : null}
        </h2>
        <CloseButton aria-label="Close images" size="sm" onClick={onClose} />
      </header>
      <form className="flex shrink-0 flex-col gap-2 px-4 pt-3 pb-2" onSubmit={submit}>
        <label className="sr-only" htmlFor={`image-prompt-${String(owner.bot)}`}>
          Describe an image
        </label>
        <textarea
          className="min-h-16 w-full resize-none rounded-xl border border-border-button-default bg-background-primary-default px-3 py-2 text-body-regular text-text-primary shadow-xs outline-none placeholder:text-text-tertiary focus-visible:ring-2 focus-visible:ring-border-focus-ring"
          disabled={disabled}
          id={`image-prompt-${String(owner.bot)}`}
          placeholder="Describe an image"
          rows={2}
          value={prompt}
          onChange={(event) => {
            setPrompt(event.target.value)
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) submit(event)
          }}
        />
        <div className="flex items-center gap-2">
          <p className="min-w-0 flex-1 text-caption-2-regular text-text-tertiary" data-image-capability="">
            {capabilityNote(provider)}
          </p>
          <Button className="shrink-0" disabled={disabled || prompt.trim() === ""} leadingIcon={RiSparkling2Line} size="small" type="submit">
            Generate
          </Button>
        </div>
      </form>
      <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden overscroll-contain px-4 pb-4 [scrollbar-width:thin]">
        {gallery === undefined || (gallery.status === "loading" && items.length === 0) ? (
          <p className="py-6 text-center text-body-regular text-text-secondary">Loading…</p>
        ) : gallery.status === "error" && items.length === 0 ? (
          <p className="py-6 text-center text-body-regular break-words text-text-destructive" role="alert">
            {gallery.error}
          </p>
        ) : items.length === 0 ? (
          <div className="flex flex-col items-center gap-2 py-10 text-center text-text-secondary" data-image-gallery-empty="">
            <RiGalleryLine aria-hidden className="size-6 text-foreground-icon-tertiary" />
            <p className="text-body-regular">No images yet</p>
            <p className="max-w-64 text-caption-1-regular text-text-tertiary">Describe one above, or ask the agent in the chat.</p>
          </div>
        ) : (
          <div className={cx("flex gap-2", columns === 1 && "flex-col")}>
            {lanes.map((lane, index) => (
              <div key={index} className="flex min-w-0 flex-1 flex-col gap-2">
                {lane.map((placed) => (
                  <Tile
                    key={placed.generation.id}
                    owner={owner}
                    placed={placed}
                    onOpen={() => {
                      setSelected(placed.generation.id)
                    }}
                  />
                ))}
              </div>
            ))}
          </div>
        )}
      </div>
      <ImageLightbox
        deletable
        generation={open}
        open={open !== null}
        owner={owner}
        onOpenChange={(next) => {
          if (!next) setSelected(null)
        }}
      />
    </div>
  )
}
