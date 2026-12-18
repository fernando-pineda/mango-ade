import { RiImageLine } from "@remixicon/react"

export function MediaPlaceholder({ failed, alt }: { failed: boolean; alt: string }) {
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
