import { useState } from "react"

import { ImageLightbox, GenerationActions, GenerationImage, ratioOf, Toast, useToast, type GenerationOwner } from "./image-generation-ui"
import type { GenerationDto } from "./ipc"

const FRAME_WIDTH = 300
const FRAME_HEIGHT = 360

const HEADLINES: Readonly<Record<GenerationDto["status"], string>> = {
  generating: "Generating image",
  done: "Image generated",
  failed: "Image not generated",
}

export function ImageGenerationFrame({ owner, generation }: { owner: GenerationOwner; generation: GenerationDto }) {
  const [open, setOpen] = useState(false)
  const [toast, showToast] = useToast()
  const ratio = ratioOf(generation)
  const width = Math.round(Math.min(FRAME_WIDTH, FRAME_HEIGHT * ratio))
  const done = generation.status === "done"
  return (
    <div className="image-generation-rise flex w-full max-w-full flex-col items-start gap-2" data-generation-status={generation.status} data-part="generation">
      {generation.status === "generating" ? null : (
        <p className="text-body-regular text-text-primary">
          {HEADLINES[generation.status]}
          <span className="text-text-tertiary"> · {generation.tool}</span>
        </p>
      )}
      <div
        aria-label={done ? `Generated image: ${generation.prompt}` : HEADLINES[generation.status]}
        aria-live="polite"
        className="relative overflow-hidden rounded-2xl bg-background-primary-default shadow-card"
        style={{ aspectRatio: String(ratio), width: `min(100%, ${String(width)}px)` }}
      >
        <GenerationImage generation={generation} owner={owner} />
        {done ? (
          <button
            aria-label={`Open ${generation.prompt === "" ? "the image" : generation.prompt} full size`}
            className="absolute inset-0 cursor-zoom-in outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-border-focus-ring"
            type="button"
            onClick={() => {
              setOpen(true)
            }}
          />
        ) : null}
        <Toast message={toast} />
      </div>
      {generation.prompt === "" ? null : (
        <p className="line-clamp-2 max-w-[min(100%,360px)] text-caption-1-regular text-text-secondary [overflow-wrap:anywhere]" title={generation.revisedPrompt ?? generation.prompt}>
          {generation.prompt}
        </p>
      )}
      {generation.status === "generating" ? null : (
        <GenerationActions
          generation={generation}
          owner={owner}
          onOpen={() => {
            setOpen(true)
          }}
          onToast={showToast}
        />
      )}
      <ImageLightbox generation={generation} open={open} owner={owner} onOpenChange={setOpen} />
    </div>
  )
}
