import { useEffect, useRef, useState } from "react"

import {
  isVideoAttachment,
  normalizedDocumentMime,
  type PromptInputAttachmentFile,
} from "@/components/ai-elements/prompt-attachments"
import {
  PromptInputAttachments,
  usePromptInputAttachments,
} from "@/components/ai-elements/prompt-input"
import {
  ComposerAttachmentTile,
  type ComposerAttachment,
  type ComposerAttachmentKind,
} from "@/components/application/composer-panel/composer-attachment-tile"
import { cx } from "@/utils/cx"

const SPREADSHEET_EXTENSIONS = new Set([".csv", ".tsv", ".xls", ".xlsx", ".xlsm", ".ods", ".numbers"])
const PRESENTATION_EXTENSIONS = new Set([".ppt", ".pptx", ".odp", ".key"])
const DOCUMENT_EXTENSIONS = new Set([".pdf", ".doc", ".docx", ".rtf", ".odt", ".pages", ".txt", ".md", ".mdx"])
const CODE_EXTENSIONS = new Set([
  ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".py", ".rs", ".go", ".java", ".kt", ".swift", ".c", ".h", ".cpp",
  ".cs", ".rb", ".php", ".sh", ".zsh", ".sql", ".css", ".scss", ".html", ".json", ".yaml", ".yml", ".toml", ".xml",
])

const LANDING_STEP_MS = 50
const LANDING_STEP_PERCENT = 7
const LANDING_STAGGER_MS = 240
const LANDING_HOLD_MS = 150
const LANDING_PACE = [0.7, 1.2, 0.9, 1.3, 0.8] as const

function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".")
  return dot < 0 ? "" : name.slice(dot).toLowerCase()
}

export function composerAttachmentKind(file: Pick<PromptInputAttachmentFile, "mediaType" | "name" | "url">): ComposerAttachmentKind {
  if (file.mediaType.startsWith("image/") && file.url.length > 0) return "image"
  if (isVideoAttachment(file)) return "video"
  const extension = extensionOf(file.name)
  const mime = normalizedDocumentMime(file)
  if (SPREADSHEET_EXTENSIONS.has(extension) || mime.includes("spreadsheet") || mime.includes("excel") || mime === "text/csv") {
    return "spreadsheet"
  }
  if (PRESENTATION_EXTENSIONS.has(extension) || mime.includes("presentation") || mime.includes("powerpoint")) {
    return "presentation"
  }
  if (
    CODE_EXTENSIONS.has(extension) ||
    mime.startsWith("text/x-") ||
    mime === "application/json" ||
    mime === "application/xml" ||
    mime.includes("javascript")
  ) {
    return "code"
  }
  if (DOCUMENT_EXTENSIONS.has(extension) || mime.startsWith("text/") || mime === "application/pdf" || mime.includes("word")) {
    return "document"
  }
  return "file"
}

export function toComposerAttachment(file: PromptInputAttachmentFile, progress?: number): ComposerAttachment {
  const kind = composerAttachmentKind(file)
  const attachment: ComposerAttachment = { id: file.id, name: file.name, kind }
  if (file.url.length > 0 && (kind === "image" || kind === "video")) attachment.src = file.url
  if (progress !== undefined) attachment.progress = progress
  return attachment
}

export function landingStep(value: number, tick: number): number {
  return Math.min(100, value + LANDING_STEP_PERCENT * (LANDING_PACE[tick % LANDING_PACE.length] ?? 1))
}

export function useLandingProgress(files: readonly PromptInputAttachmentFile[]): ReadonlyMap<string, number> {
  const [progress, setProgress] = useState<ReadonlyMap<string, number>>(() => new Map())
  const known = useRef<Set<string> | null>(null)
  const timers = useRef(new Set<number>())

  useEffect(() => {
    const live = timers.current
    return () => {
      for (const timer of live) window.clearTimeout(timer)
      live.clear()
    }
  }, [])

  useEffect(() => {
    const ids = files.map((file) => file.id)
    if (known.current === null) {
      known.current = new Set(ids)
      return
    }
    const seen = known.current
    const fresh = ids.filter((id) => !seen.has(id))
    for (const id of ids) seen.add(id)
    const schedule = (run: () => void, delay: number) => {
      const timer = window.setTimeout(() => {
        timers.current.delete(timer)
        run()
      }, delay)
      timers.current.add(timer)
    }
    const set = (id: string, value: number | undefined) => {
      setProgress((current) => {
        const next = new Map(current)
        if (value === undefined) next.delete(id)
        else next.set(id, value)
        return next
      })
    }
    fresh.forEach((id, index) => {
      set(id, 0)
      let value = 0
      let tick = 0
      const advance = () => {
        value = landingStep(value, tick)
        tick += 1
        set(id, Math.round(value))
        if (value < 100) schedule(advance, LANDING_STEP_MS)
        else schedule(() => { set(id, undefined) }, LANDING_HOLD_MS)
      }
      schedule(advance, LANDING_STAGGER_MS * index + LANDING_STEP_MS)
    })
  }, [files])

  return progress
}

export function ComposerAttachmentTiles({ className }: { className?: string }) {
  const { files, remove } = usePromptInputAttachments()
  const progress = useLandingProgress(files)
  return (
    <PromptInputAttachments className={cx("items-start gap-2", className)}>
      {(file) => (
        <ComposerAttachmentTile
          attachment={toComposerAttachment(file, progress.get(file.id))}
          onRemove={() => {
            remove(file.id)
          }}
        />
      )}
    </PromptInputAttachments>
  )
}
