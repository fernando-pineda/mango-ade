import { useState } from "react"
import type { FileUIPart } from "ai"

import { XIcon } from "@/components/animate-ui/icons/x"
import { Button } from "@/components/ui/button"
import { Dialog, DialogClose, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { cn } from "@/lib/utils"

import type { BotUIMessage } from "./chunks"
import { CollapsibleText } from "./collapsible-text"

type PreviewImage = {
  url: string
  alt: string
}

export function imagePartsOf(message: BotUIMessage): FileUIPart[] {
  return message.parts.filter(
    (part): part is FileUIPart => part.type === "file" && part.mediaType.startsWith("image/"),
  )
}

export function textOfUserMessage(message: BotUIMessage): string {
  return message.parts
    .filter((part) => part.type === "text")
    .map((part) => part.text)
    .join("\n")
}

export function dispatchPreparedBotMessage(
  sendMessage: (
    message: { text: string; files?: FileUIPart[] } | { files: FileUIPart[] },
  ) => Promise<void>,
  payload: { text: string; files: FileUIPart[] },
): Promise<void> {
  if (payload.text.length > 0 && payload.files.length > 0) {
    return sendMessage({ text: payload.text, files: payload.files })
  }
  if (payload.files.length > 0) {
    return sendMessage({ files: payload.files })
  }
  return sendMessage({ text: payload.text })
}

export function ImageLightboxBody({ image }: { image: PreviewImage | null }) {
  return (
    <>
      <div className="mb-2 flex items-center justify-between gap-3">
        <DialogTitle className="min-w-0 truncate text-sm font-medium">
          {image?.alt ?? "Attached image"}
        </DialogTitle>
        <DialogClose
          render={
            <Button aria-label="Close image preview" size="icon-sm" type="button" variant="ghost">
              <XIcon size={14} />
            </Button>
          }
        />
      </div>
      {image === null ? null : (
        <img
          alt={image.alt}
          className="max-h-[80vh] max-w-full rounded-lg object-contain"
          src={image.url}
        />
      )}
    </>
  )
}

export function ImageLightbox({
  image,
  onOpenChange,
}: {
  image: PreviewImage | null
  onOpenChange: (open: boolean) => void
}) {
  return (
    <Dialog open={image !== null} onOpenChange={onOpenChange}>
      <DialogContent className="w-auto max-w-[min(92vw,960px)] p-3">
        <ImageLightboxBody image={image} />
      </DialogContent>
    </Dialog>
  )
}

export function UserMessageContent({
  message,
  tone = "desktop",
}: {
  message: BotUIMessage
  tone?: "desktop" | "mobile"
}) {
  const [preview, setPreview] = useState<PreviewImage | null>(null)
  const images = imagePartsOf(message)
  const text = textOfUserMessage(message)
  const single = images.length === 1

  return (
    <>
      <div className="flex flex-col gap-2">
        {images.length > 0 ? (
          <div className="flex flex-wrap gap-2">
            {images.map((part, index) => {
              const alt = part.filename ?? "Attached image"
              return (
                <button
                  key={`${message.id}-img-${String(index)}`}
                  aria-label={`Open ${alt}`}
                  className={cn(
                    "group/img block overflow-hidden rounded-lg border transition-opacity hover:opacity-90 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                    tone === "mobile" ? "border-white/15 bg-black/30" : "border-border/70 bg-background/40",
                  )}
                  data-user-image=""
                  type="button"
                  onClick={() => {
                    setPreview({ url: part.url, alt })
                  }}
                >
                  <img
                    alt={alt}
                    className={single ? "max-h-60 max-w-64 object-cover" : "size-24 object-cover"}
                    src={part.url}
                  />
                </button>
              )
            })}
          </div>
        ) : null}
        {text.length > 0 ? (
          <CollapsibleText fadeClassName="from-muted" text={text}>
            <span className="block whitespace-pre-wrap">{text}</span>
          </CollapsibleText>
        ) : null}
      </div>
      <ImageLightbox
        image={preview}
        onOpenChange={(open) => {
          if (!open) setPreview(null)
        }}
      />
    </>
  )
}