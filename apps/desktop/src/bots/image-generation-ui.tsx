import "./image-generation.css"

import {
  RiCheckLine,
  RiDeleteBinFill,
  RiDeleteBinLine,
  RiDownload2Line,
  RiErrorWarningLine,
  RiExpandDiagonalSLine,
  RiFileCopyLine,
  RiRefreshLine,
  RiThumbDownFill,
  RiThumbDownLine,
  RiThumbUpFill,
  RiThumbUpLine,
  type RemixiconComponentType,
} from "@remixicon/react"
import { useEffect, useRef, useState, type CSSProperties } from "react"
import { Focusable } from "react-aria-components"

import { Button } from "@/components/base/buttons/button"
import { CloseButton } from "@/components/base/buttons/close-button"
import { Modal, ModalTitle, useModalClose } from "@/components/base/modal/modal"
import { Tooltip, TooltipTrigger } from "@/components/base/tooltip/tooltip"
import type { PlaceId } from "@/lib/ipc"
import { cx } from "@/utils/cx"

import { useMediaUrl } from "./attachment-url"
import { deleteGeneration, downloadGeneration, rateGeneration, regeneratePrompt, sendImagePrompt } from "./generation-actions"
import type { GenerationDto } from "./ipc"
import { useCopied } from "./user-message"

const DEFAULT_RATIO = 4 / 5
const TOAST_MS = 2200
const CONFIRM_MS = 3000

export type GenerationOwner = { place: PlaceId; bot: number }

export function ratioOf(generation: GenerationDto): number {
  const image = generation.image
  return image !== undefined && image.width > 0 && image.height > 0 ? image.width / image.height : DEFAULT_RATIO
}

export function promptToCopy(generation: GenerationDto): string {
  return generation.revisedPrompt ?? generation.prompt
}

export function useElapsedSeconds(startedAtMs: number, running: boolean): number {
  const [origin] = useState(() => Math.min(startedAtMs, Date.now()))
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!running) return
    const timer = setInterval(() => {
      setNow(Date.now())
    }, 1000)
    return () => {
      clearInterval(timer)
    }
  }, [running])
  return Math.max(0, Math.floor((now - origin) / 1000))
}

export function useConfirm(): [boolean, (action: () => void) => void] {
  const [armed, setArmed] = useState(false)
  useEffect(() => {
    if (!armed) return
    const timer = setTimeout(() => {
      setArmed(false)
    }, CONFIRM_MS)
    return () => {
      clearTimeout(timer)
    }
  }, [armed])
  return [
    armed,
    (action) => {
      if (!armed) {
        setArmed(true)
        return
      }
      setArmed(false)
      action()
    },
  ]
}

export function useVisible<T extends Element>(): [React.RefObject<T | null>, boolean] {
  const ref = useRef<T>(null)
  const [visible, setVisible] = useState(typeof IntersectionObserver === "undefined")
  useEffect(() => {
    const node = ref.current
    if (node === null || typeof IntersectionObserver === "undefined") return
    const observer = new IntersectionObserver(
      (entries) => {
        setVisible(entries.some((entry) => entry.isIntersecting))
      },
      { rootMargin: "400px" },
    )
    observer.observe(node)
    return () => {
      observer.disconnect()
    }
  }, [])
  return [ref, visible]
}

function GeneratingField({ startedAtMs, compact = false }: { startedAtMs: number; compact?: boolean }) {
  const seconds = useElapsedSeconds(startedAtMs, true)
  return (
    <>
      <div aria-hidden className="image-generation-dots absolute inset-0 opacity-70" />
      <div aria-hidden className="image-generation-wave absolute inset-0" />
      <div aria-hidden className="image-generation-wave absolute inset-0" data-late="" />
      {compact ? null : (
        <div className="absolute inset-x-0 bottom-0 flex items-center justify-between gap-3 bg-linear-to-t from-background-primary-default via-background-primary-default/85 to-transparent px-3 pt-6 pb-3 text-body-2-medium text-text-tertiary">
          <span className="agent-progress-loading-text inline-block">Generating image</span>
          <span className="shrink-0 tabular-nums" data-generation-elapsed="">
            {seconds}s
          </span>
        </div>
      )}
    </>
  )
}

export function GenerationImage({
  owner,
  generation,
  compact = false,
  className,
  fit = "cover",
}: {
  owner: GenerationOwner
  generation: GenerationDto
  compact?: boolean
  className?: string
  fit?: "cover" | "contain"
}) {
  const image = generation.image
  const { url, failed } = useMediaUrl(
    owner.place,
    owner.bot,
    image === undefined ? undefined : { type: "attachment", id: image.attachmentId, mimeType: image.mimeType, size: image.size },
  )
  const [shown, setShown] = useState(false)
  if (generation.status === "generating") return <GeneratingField compact={compact} startedAtMs={generation.startedAtMs} />
  if (generation.status === "failed" || failed) {
    return (
      <div className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 bg-background-secondary-default p-3 text-center" role="note">
        <RiErrorWarningLine aria-hidden className="size-5 text-foreground-icon-tertiary" />
        {compact ? null : (
          <p className="line-clamp-3 text-caption-1-regular text-text-secondary [overflow-wrap:anywhere]">{generation.error ?? "The image could not be loaded."}</p>
        )}
      </div>
    )
  }
  return (
    <>
      {url === null ? <div aria-hidden className="image-generation-dots absolute inset-0 opacity-50" /> : null}
      {url === null ? null : (
        <img
          alt={generation.prompt === "" ? "Generated image" : generation.prompt}
          className={cx("image-generation-reveal absolute inset-0 size-full", fit === "cover" ? "object-cover" : "object-contain", className)}
          data-shown={shown ? "" : undefined}
          decoding="async"
          draggable={false}
          src={url}
          onLoad={() => {
            setShown(true)
          }}
        />
      )}
    </>
  )
}

function ActionButton({
  icon: Icon,
  label,
  pressed,
  onPress,
}: {
  icon: RemixiconComponentType
  label: string
  pressed?: boolean
  onPress: () => void
}) {
  return (
    <TooltipTrigger delay={200}>
      <Focusable>
        <button
          aria-label={label}
          aria-pressed={pressed}
          className="group flex size-7 cursor-pointer items-center justify-center rounded-lg bg-background-tertiary-default transition-colors duration-150 hover:bg-background-secondary-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring"
          data-generation-action={label}
          type="button"
          onClick={onPress}
        >
          <Icon aria-hidden className="size-4 text-foreground-icon-secondary transition-colors duration-150 group-hover:text-foreground-icon-primary" />
        </button>
      </Focusable>
      <Tooltip size="sm">{label}</Tooltip>
    </TooltipTrigger>
  )
}

export function GenerationActions({
  owner,
  generation,
  onOpen,
  onToast,
  deletable = false,
  copyable = true,
}: {
  owner: GenerationOwner
  generation: GenerationDto
  onOpen?: () => void
  onToast?: (message: string) => void
  deletable?: boolean
  copyable?: boolean
}) {
  const { copied, copy } = useCopied(promptToCopy(generation))
  const [armed, confirm] = useConfirm()
  const done = generation.status === "done"
  const rate = (feedback: "good" | "bad") => {
    const next = generation.feedback === feedback ? null : feedback
    void rateGeneration(owner.place, owner.bot, generation, next)
    if (next !== null) onToast?.(next === "good" ? "Thanks for the feedback" : "Noted. Regenerate for a new take")
  }
  return (
    <div className="flex flex-wrap items-center gap-1.5" data-generation-actions="">
      {done ? (
        <>
          <ActionButton icon={generation.feedback === "good" ? RiThumbUpFill : RiThumbUpLine} label="Good image" pressed={generation.feedback === "good"} onPress={() => { rate("good") }} />
          <ActionButton icon={generation.feedback === "bad" ? RiThumbDownFill : RiThumbDownLine} label="Bad image" pressed={generation.feedback === "bad"} onPress={() => { rate("bad") }} />
        </>
      ) : null}
      {copyable && generation.prompt !== "" ? <ActionButton icon={copied ? RiCheckLine : RiFileCopyLine} label={copied ? "Copied" : "Copy prompt"} onPress={copy} /> : null}
      {done ? <ActionButton icon={RiDownload2Line} label="Download" onPress={() => void downloadGeneration(owner.place, owner.bot, generation)} /> : null}
      {done && onOpen !== undefined ? <ActionButton icon={RiExpandDiagonalSLine} label="Open full size" onPress={onOpen} /> : null}
      {generation.status !== "generating" && generation.prompt !== "" ? (
        <ActionButton icon={RiRefreshLine} label={done ? "Regenerate" : "Try again"} onPress={() => void sendImagePrompt(owner.place, owner.bot, regeneratePrompt(generation))} />
      ) : null}
      {deletable && generation.status !== "generating" ? <ActionButton icon={armed ? RiDeleteBinFill : RiDeleteBinLine} label={armed ? "Confirm delete" : "Delete"} pressed={armed} onPress={() => { confirm(() => void deleteGeneration(owner.place, owner.bot, generation)) }} /> : null}
    </div>
  )
}

export function useToast(): [string | null, (message: string) => void] {
  const [toast, setToast] = useState<string | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(
    () => () => {
      if (timer.current !== null) clearTimeout(timer.current)
    },
    [],
  )
  return [
    toast,
    (message) => {
      if (timer.current !== null) clearTimeout(timer.current)
      setToast(message)
      timer.current = setTimeout(() => {
        setToast(null)
      }, TOAST_MS)
    },
  ]
}

export function Toast({ message }: { message: string | null }) {
  if (message === null) return null
  return (
    <div className="image-generation-rise pointer-events-none absolute inset-x-3 bottom-3 rounded-lg bg-neutral-950/80 px-2.5 py-1.5 text-center text-body-2-medium text-white" role="status">
      {message}
    </div>
  )
}

export function ImageLightboxContent({ owner, generation, deletable = false }: { owner: GenerationOwner; generation: GenerationDto; deletable?: boolean }) {
  const ratio = ratioOf(generation)
  const frame: CSSProperties = { aspectRatio: String(ratio), width: `min(100%, calc(min(72vh, 760px) * ${String(ratio)}))` }
  return (
    <div className="flex min-h-0 flex-col gap-3 overflow-y-auto px-4" data-generation-lightbox="">
      <div className="relative mx-auto shrink-0 overflow-hidden rounded-2xl bg-background-secondary-default" style={frame}>
        <GenerationImage fit="contain" generation={generation} owner={owner} />
      </div>
      <GenerationActions copyable={false} deletable={deletable} generation={generation} owner={owner} />
    </div>
  )
}

export function ImageLightboxHeader({ generation }: { generation: GenerationDto }) {
  const close = useModalClose()
  const { copied, copy } = useCopied(promptToCopy(generation))
  return (
    <div className="flex shrink-0 items-center gap-3 px-4">
      <ModalTitle className="min-w-0 flex-1 py-1 text-body-medium text-text-primary">Image</ModalTitle>
      {generation.prompt === "" ? null : (
        <Button leadingIcon={copied ? RiCheckLine : RiFileCopyLine} size="xs" variant="secondary" onClick={copy}>
          {copied ? "Copied" : "Copy prompt"}
        </Button>
      )}
      <CloseButton aria-label="Close" className="-me-1 shrink-0" size="sm" onClick={close} />
    </div>
  )
}

export function ImageLightbox({
  owner,
  generation,
  open,
  deletable = false,
  onOpenChange,
}: {
  owner: GenerationOwner
  generation: GenerationDto | null
  open: boolean
  deletable?: boolean
  onOpenChange: (open: boolean) => void
}) {
  const [last, setLast] = useState(generation)
  if (generation !== null && generation !== last) setLast(generation)
  const shown = generation ?? last
  return (
    <Modal aria-label="Image preview" isOpen={open && generation !== null} size="xl" onOpenChange={onOpenChange}>
      {shown === null ? null : (
        <>
          <ImageLightboxHeader generation={shown} />
          <ImageLightboxContent deletable={deletable} generation={shown} owner={owner} />
        </>
      )}
    </Modal>
  )
}
