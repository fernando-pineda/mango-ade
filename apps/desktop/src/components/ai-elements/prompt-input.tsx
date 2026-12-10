import { RiArrowUpLine, RiAttachment2, RiCheckboxCircleLine, RiCloseLine, RiFileTextLine, RiPlayLine, RiSlashCommands2, RiSteering2Line, RiStopFill } from "@remixicon/react"
import { SpinnerGlyph } from "@/components/base/spinner/spinner"
import { AnimatePresence, motion } from "motion/react"
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type ClipboardEvent,
  type ComponentProps,
  type DragEvent,
  type SyntheticEvent,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react"

import { Button } from "@/components/base/buttons/button"
import { cx } from "@/utils/cx"

import {
  attachmentCompressionNoticeStore,
  dismissAttachmentCompressionNotice,
  extractFilePath,
  formatAttachmentSize,
  isVideoAttachment,
  normalizedVideoMime,
  type PromptInputAttachmentFile,
} from "./prompt-attachments"

export type { PromptInputAttachmentFile }

export type PromptInputStatus = "ready" | "submitted" | "streaming" | "error"

export type PromptInputCommand = {
  id: string
  name: string
  description: string
  insert?: string
  onSelect?: () => void
}

export type PromptInputIntent = "queue" | "steer"

export type PromptInputMessage = {
  text: string
  files: PromptInputAttachmentFile[]
  intent?: PromptInputIntent
}

const MAX_HISTORY_ITEMS = 50

const MENU_SPRING = { type: "spring", stiffness: 460, damping: 34 } as const
const CHIP_TRANSITION = { duration: 0.16, ease: "easeOut" } as const
const BUTTON_MORPH_TRANSITION = { duration: 0.14, ease: "easeOut" } as const

function isOnFirstLine(value: string, selectionStart: number): boolean {
  return !value.slice(0, selectionStart).includes("\n")
}

function isOnLastLine(value: string, selectionEnd: number): boolean {
  return !value.slice(selectionEnd).includes("\n")
}

function filterCommands(
  commands: readonly PromptInputCommand[],
  query: string,
): PromptInputCommand[] {
  const needle = query.toLowerCase()
  if (needle.length === 0) return [...commands]
  const prefixMatches: PromptInputCommand[] = []
  const secondaryMatches: PromptInputCommand[] = []
  for (const command of commands) {
    const name = command.name.toLowerCase()
    if (name.startsWith(needle)) {
      prefixMatches.push(command)
    } else if (name.includes(needle) || command.description.toLowerCase().includes(needle)) {
      secondaryMatches.push(command)
    }
  }
  return [...prefixMatches, ...secondaryMatches]
}

function createAttachment(file: File): PromptInputAttachmentFile {
  const rawMediaType = file.type || "application/octet-stream"
  const videoMime = normalizedVideoMime({ mediaType: rawMediaType, name: file.name })
  const mediaType = videoMime ?? rawMediaType
  const isMedia = mediaType.startsWith("image/") || videoMime !== null
  const url = isMedia && typeof URL.createObjectURL === "function" ? URL.createObjectURL(file) : ""
  const id =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${file.name}-${String(file.size)}-${String(Date.now())}-${String(Math.random())}`
  const path = extractFilePath(file)
  return path === undefined
    ? { id, name: file.name, mediaType, size: file.size, url, file }
    : { id, name: file.name, mediaType, size: file.size, url, file, path }
}

function revokeAttachmentUrl(attachment: PromptInputAttachmentFile): void {
  if (attachment.url.startsWith("blob:") && typeof URL.revokeObjectURL === "function") {
    URL.revokeObjectURL(attachment.url)
  }
}

type PromptInputContextValue = {
  text: string
  setText: (next: string, options?: { keepHistory?: boolean }) => void
  files: readonly PromptInputAttachmentFile[]
  addFiles: (incoming: FileList | readonly File[]) => void
  removeFile: (id: string) => void
  clearFiles: () => void
  openFileDialog: () => void
  submit: (intent?: PromptInputIntent) => void
  disabled: boolean
  busy: boolean
  canSubmit: boolean
  isDragging: boolean
  textareaRef: RefObject<HTMLTextAreaElement | null>
  commands: readonly PromptInputCommand[]
  filteredCommands: readonly PromptInputCommand[]
  slashOpen: boolean
  activeCommandIndex: number
  setActiveCommandIndex: (index: number) => void
  selectCommand: (command: PromptInputCommand) => void
  dismissSlash: () => void
  cycleHistoryUp: (selectionStart: number) => boolean
  cycleHistoryDown: (selectionEnd: number) => boolean
  menuId: string
  variant: "default" | "pill" | "mobile"
}

const PromptInputContext = createContext<PromptInputContextValue | null>(null)

function usePromptInputContext(): PromptInputContextValue {
  const ctx = useContext(PromptInputContext)
  if (ctx === null) {
    throw new Error("PromptInput components must be rendered inside <PromptInput>")
  }
  return ctx
}

export function usePromptInputAttachments() {
  const { files, addFiles, removeFile, clearFiles, openFileDialog } = usePromptInputContext()
  return {
    files,
    add: addFiles,
    remove: removeFile,
    clear: clearFiles,
    openFileDialog,
  }
}

export type PromptInputProps = Omit<ComponentProps<"form">, "onSubmit"> & {
  onSubmit: (message: PromptInputMessage) => void | Promise<void>
  value?: string
  defaultValue?: string
  onValueChange?: (value: string) => void
  disabled?: boolean
  busy?: boolean
  allowSubmitWhileBusy?: boolean
  accept?: string
  multiple?: boolean
  maxFiles?: number
  commands?: readonly PromptInputCommand[]
  initialHistory?: readonly string[]
  variant?: "default" | "pill" | "mobile"
  beforeForm?: ReactNode
}

export function PromptInput({
  onSubmit,
  value,
  defaultValue = "",
  onValueChange,
  disabled = false,
  busy = false,
  allowSubmitWhileBusy = false,
  accept,
  multiple = true,
  maxFiles,
  commands = [],
  initialHistory = [],
  variant = "default",
  beforeForm,
  className,
  children,
  ...props
}: PromptInputProps) {
  const isControlled = value !== undefined
  const [uncontrolledText, setUncontrolledText] = useState(defaultValue)
  const text = isControlled ? value : uncontrolledText

  const [files, setFiles] = useState<PromptInputAttachmentFile[]>([])
  const [isDragging, setIsDragging] = useState(false)
  const [slashDismissed, setSlashDismissed] = useState(false)
  const [activeCommandIndex, setActiveCommandIndex] = useState(0)

  const [history, setHistory] = useState<string[]>(() =>
    initialHistory.filter((entry) => entry.trim().length > 0).slice(-MAX_HISTORY_ITEMS),
  )
  const historyIndexRef = useRef(-1)
  const draftBackupRef = useRef("")
  const dragDepthRef = useRef(0)
  const filesRef = useRef<PromptInputAttachmentFile[]>(files)
  const formRef = useRef<HTMLFormElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const menuId = useId()

  useEffect(() => {
    filesRef.current = files
  }, [files])

  useEffect(
    () => () => {
      for (const item of filesRef.current) revokeAttachmentUrl(item)
    },
    [],
  )

  const setText = useCallback(
    (next: string, options?: { keepHistory?: boolean }) => {
      if (!options?.keepHistory) {
        historyIndexRef.current = -1
      }
      setSlashDismissed(false)
      setActiveCommandIndex(0)
      if (!isControlled) setUncontrolledText(next)
      onValueChange?.(next)
    },
    [isControlled, onValueChange],
  )

  const addFiles = useCallback(
    (incoming: FileList | readonly File[]) => {
      if (disabled) return
      const list = Array.from(incoming)
      if (list.length === 0) return
      setFiles((current) => {
        const capacity = maxFiles === undefined ? list.length : Math.max(0, maxFiles - current.length)
        if (capacity === 0) return current
        const nextItems = list.slice(0, capacity).map(createAttachment)
        return [...current, ...nextItems]
      })
    },
    [disabled, maxFiles],
  )

  const restoreFocus = useCallback(() => {
    if (variant === "mobile" || typeof document === "undefined") return
    const focusIfSafe = () => {
      const el = textareaRef.current
      if (el === null || !el.isConnected || el.disabled) return
      const active = document.activeElement
      if (active === el) return
      if (active === null || active === document.body || formRef.current?.contains(active)) {
        el.focus({ preventScroll: true })
      }
    }
    focusIfSafe()
    queueMicrotask(focusIfSafe)
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(focusIfSafe)
    }
  }, [variant])

  const removeFile = useCallback(
    (id: string) => {
      setFiles((current) => {
        const target = current.find((item) => item.id === id)
        if (target !== undefined) revokeAttachmentUrl(target)
        return current.filter((item) => item.id !== id)
      })
      restoreFocus()
    },
    [restoreFocus],
  )

  const clearFiles = useCallback(() => {
    setFiles((current) => {
      for (const item of current) revokeAttachmentUrl(item)
      return []
    })
  }, [])

  const openFileDialog = useCallback(() => {
    if (disabled) return
    fileInputRef.current?.click()
  }, [disabled])

  const slashMatch = /^\/([^\s]*)$/.exec(text)
  const slashQuery = slashMatch !== null ? (slashMatch[1] ?? "") : null
  const filteredCommands = useMemo(
    () => (slashQuery !== null && commands.length > 0 ? filterCommands(commands, slashQuery) : []),
    [commands, slashQuery],
  )
  const slashOpen = !disabled && !slashDismissed && slashQuery !== null && filteredCommands.length > 0
  const clampedActiveIndex =
    filteredCommands.length === 0 ? 0 : Math.min(activeCommandIndex, filteredCommands.length - 1)

  const canSubmit = !disabled && (!busy || allowSubmitWhileBusy) && (text.trim().length > 0 || files.length > 0)

  const submit = useCallback((intent?: PromptInputIntent) => {
    if (disabled || (busy && !allowSubmitWhileBusy)) return
    const trimmed = text.trim()
    if (trimmed.length === 0 && files.length === 0) return

    const outgoingFiles = [...files]
    if (trimmed.length > 0) {
      setHistory((prev) => {
        if (prev.at(-1) === trimmed) return prev
        return [...prev.slice(-(MAX_HISTORY_ITEMS - 1)), trimmed]
      })
    }
    historyIndexRef.current = -1
    draftBackupRef.current = ""
    setSlashDismissed(false)
    setActiveCommandIndex(0)
    if (!isControlled) setUncontrolledText("")
    onValueChange?.("")
    setFiles([])
    restoreFocus()
    void Promise.resolve(onSubmit({ text: trimmed, files: outgoingFiles, ...(intent === undefined ? {} : { intent }) })).finally(() => {
      for (const item of outgoingFiles) revokeAttachmentUrl(item)
    })
  }, [allowSubmitWhileBusy, busy, disabled, files, isControlled, onSubmit, onValueChange, restoreFocus, text])

  const selectCommand = useCallback(
    (command: PromptInputCommand) => {
      if (command.onSelect !== undefined) {
        setText("")
        setSlashDismissed(true)
        command.onSelect()
        return
      }
      const nextValue = command.insert ?? `/${command.name} `
      setText(nextValue)
      setSlashDismissed(true)
      requestAnimationFrame(() => {
        const el = textareaRef.current
        if (!el) return
        el.focus()
        el.setSelectionRange(nextValue.length, nextValue.length)
      })
    },
    [setText],
  )

  const dismissSlash = useCallback(() => {
    setSlashDismissed(true)
  }, [])

  const cycleHistoryUp = useCallback(
    (selectionStart: number): boolean => {
      if (history.length === 0 || !isOnFirstLine(text, selectionStart)) return false
      const currentIdx = historyIndexRef.current
      if (currentIdx === -1) {
        draftBackupRef.current = text
        const nextIdx = history.length - 1
        historyIndexRef.current = nextIdx
        const entry = history[nextIdx] ?? ""
        setText(entry, { keepHistory: true })
        requestAnimationFrame(() => {
          textareaRef.current?.setSelectionRange(0, 0)
        })
        return true
      }
      if (currentIdx > 0) {
        const nextIdx = currentIdx - 1
        historyIndexRef.current = nextIdx
        const entry = history[nextIdx] ?? ""
        setText(entry, { keepHistory: true })
        requestAnimationFrame(() => {
          textareaRef.current?.setSelectionRange(0, 0)
        })
        return true
      }
      return true
    },
    [history, setText, text],
  )

  const cycleHistoryDown = useCallback(
    (selectionEnd: number): boolean => {
      const currentIdx = historyIndexRef.current
      if (currentIdx === -1 || !isOnLastLine(text, selectionEnd)) return false
      if (currentIdx < history.length - 1) {
        const nextIdx = currentIdx + 1
        historyIndexRef.current = nextIdx
        const entry = history[nextIdx] ?? ""
        setText(entry, { keepHistory: true })
        requestAnimationFrame(() => {
          textareaRef.current?.setSelectionRange(entry.length, entry.length)
        })
        return true
      }
      historyIndexRef.current = -1
      const restored = draftBackupRef.current
      setText(restored, { keepHistory: true })
      requestAnimationFrame(() => {
        textareaRef.current?.setSelectionRange(restored.length, restored.length)
      })
      return true
    },
    [history, setText, text],
  )

  const handleDragEnter = (event: DragEvent<HTMLFormElement>) => {
    if (disabled || !event.dataTransfer.types.includes("Files")) return
    event.preventDefault()
    dragDepthRef.current += 1
    setIsDragging(true)
  }

  const handleDragOver = (event: DragEvent<HTMLFormElement>) => {
    if (disabled || !event.dataTransfer.types.includes("Files")) return
    event.preventDefault()
    event.dataTransfer.dropEffect = "copy"
  }

  const handleDragLeave = (event: DragEvent<HTMLFormElement>) => {
    if (!event.dataTransfer.types.includes("Files")) return
    event.preventDefault()
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1)
    if (dragDepthRef.current === 0) setIsDragging(false)
  }

  const handleDrop = (event: DragEvent<HTMLFormElement>) => {
    event.preventDefault()
    dragDepthRef.current = 0
    setIsDragging(false)
    if (disabled) return
    if (event.dataTransfer.files.length > 0) {
      addFiles(event.dataTransfer.files)
    }
  }

  const handleFormSubmit = (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault()
    submit()
  }

  const handleFileInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    const selected = event.currentTarget.files
    if (selected !== null && selected.length > 0) {
      addFiles(selected)
      restoreFocus()
    }
    event.currentTarget.value = ""
  }

  const contextValue = useMemo<PromptInputContextValue>(
    () => ({
      text,
      setText,
      files,
      addFiles,
      removeFile,
      clearFiles,
      openFileDialog,
      submit,
      disabled,
      busy,
      canSubmit,
      isDragging,
      textareaRef,
      commands,
      filteredCommands,
      slashOpen,
      activeCommandIndex: clampedActiveIndex,
      setActiveCommandIndex,
      selectCommand,
      dismissSlash,
      cycleHistoryUp,
      cycleHistoryDown,
      menuId,
      variant,
    }),
    [
      addFiles,
      busy,
      canSubmit,
      clampedActiveIndex,
      clearFiles,
      commands,
      cycleHistoryDown,
      cycleHistoryUp,
      disabled,
      dismissSlash,
      files,
      filteredCommands,
      isDragging,
      menuId,
      openFileDialog,
      removeFile,
      selectCommand,
      setText,
      slashOpen,
      submit,
      text,
      variant,
    ],
  )

  return (
    <PromptInputContext.Provider value={contextValue}>
      <div className="relative w-full" data-slot="prompt-input-root">
        {beforeForm}
        <PromptInputCompressionNotice />
        <PromptInputSlashMenu />
        <form
          ref={formRef}
          className={cx(
            "relative flex w-full flex-col overflow-hidden transition-colors",
            variant === "mobile"
              ? "rounded-[24px] border border-separator-border bg-background-primary-default shadow-dropdown focus-within:border-border-button-hover"
              : variant === "pill"
                ? "rounded-[28px] border border-separator-border bg-background-primary-default shadow-card focus-within:border-border-button-hover"
                : "rounded-xl border border-border-button-default bg-background-primary-default/85 shadow-sm focus-within:border-border-focus-ring focus-within:ring-2 focus-within:ring-border-focus-ring",
            isDragging &&
              (variant === "mobile"
                ? "border-accent-500/80 bg-background-tertiary-default"
                : variant === "pill"
                  ? "border-accent-500/80 bg-background-tertiary-default ring-2 ring-accent-500/30"
                  : "border-accent-500 bg-accent-500/[0.06] ring-2 ring-accent-500/35"),
            disabled && "opacity-60",
            className,
          )}
          data-dragging={isDragging ? "true" : undefined}
          data-slot="prompt-input"
          onDragEnter={handleDragEnter}
          onDragLeave={handleDragLeave}
          onDragOver={handleDragOver}
          onDrop={handleDrop}
          onSubmit={handleFormSubmit}
          {...props}
        >
          <input
            ref={fileInputRef}
            accept={accept}
            aria-label="Attach files"
            className="hidden"
            multiple={multiple}
            tabIndex={-1}
            type="file"
            onChange={handleFileInputChange}
          />
          {children}
          <AnimatePresence>
            {isDragging ? (
              <motion.div
                key="drop-overlay"
                animate={{ opacity: 1 }}
                className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center gap-2 rounded-[inherit] bg-background-full/90 text-xs font-medium text-accent-600 backdrop-blur-xs"
                data-slot="prompt-input-dropzone"
                exit={{ opacity: 0 }}
                initial={{ opacity: 0 }}
                transition={{ duration: 0.14 }}
              >
                <RiAttachment2 size={15} />
                <span>Drop files to attach</span>
              </motion.div>
            ) : null}
          </AnimatePresence>
        </form>
      </div>
    </PromptInputContext.Provider>
  )
}

export function PromptInputCompressionNotice() {
  const notices = attachmentCompressionNoticeStore.use((items) => items)
  const { variant } = usePromptInputContext()

  return (
    <AnimatePresence initial={false}>
      {notices.length > 0 ? (
        <motion.div
          key="compression-notice"
          animate={{ opacity: 1, y: 0 }}
          aria-live="polite"
          className={cx(
            "mb-2 flex items-start justify-between gap-2 rounded-xl border px-3 py-2 text-xs shadow-sm",
            variant === "mobile"
              ? "border-separator-border bg-background-primary-default text-state-success-text"
              : variant === "pill"
                ? "rounded-2xl border-separator-border bg-background-primary-default text-state-success-text"
                : "border-emerald-500/30 bg-emerald-500/10 text-text-primary",
          )}
          data-slot="prompt-input-compression-notice"
          exit={{ opacity: 0, y: 4 }}
          initial={{ opacity: 0, y: 4 }}
          role="status"
          transition={CHIP_TRANSITION}
        >
          <div className="flex min-w-0 flex-1 items-start gap-2">
            <RiCheckboxCircleLine
              aria-hidden
              className="mt-0.5 shrink-0 text-state-success-text"
              size={14}
            />
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              {notices.map((notice) => (
                <p key={notice.id} className="leading-snug break-words" data-compression-notice-item={notice.id}>
                  {notice.message}
                </p>
              ))}
            </div>
          </div>
          <button
            aria-label="Dismiss compression notice"
            className={cx(
              "flex size-5 shrink-0 items-center justify-center rounded-md transition-colors",
              variant === "default"
                ? "text-text-secondary hover:bg-background-tertiary-default hover:text-text-primary"
                : "text-text-secondary hover:bg-background-tertiary-default hover:text-text-primary",
            )}
            type="button"
            onClick={() => {
              dismissAttachmentCompressionNotice()
            }}
          >
            <RiCloseLine aria-hidden size={12} />
          </button>
        </motion.div>
      ) : null}
    </AnimatePresence>
  )
}

function PromptInputSlashMenu() {
  const {
    slashOpen,
    filteredCommands,
    activeCommandIndex,
    setActiveCommandIndex,
    selectCommand,
    menuId,
    variant,
  } = usePromptInputContext()

  return (
    <AnimatePresence>
      {slashOpen ? (
        <motion.div
          key="slash-menu"
          animate={{ opacity: 1, y: 0, scale: 1 }}
          className={cx(
            "absolute right-0 bottom-full left-0 z-30 mb-2 overflow-hidden rounded-xl border p-1.5 shadow-2xl backdrop-blur-md",
            variant === "mobile"
              ? "border-separator-border bg-background-primary-default text-text-primary"
              : variant === "pill"
                ? "rounded-2xl border-separator-border bg-background-primary-default text-text-primary"
                : "border-separator-border bg-background-primary-default/95 text-text-primary",
          )}
          data-slot="prompt-input-slash-menu"
          exit={{ opacity: 0, y: 8, scale: 0.98 }}
          id={menuId}
          initial={{ opacity: 0, y: 8, scale: 0.98 }}
          role="listbox"
          transition={MENU_SPRING}
        >
          <div className="mb-1 flex items-center gap-1.5 px-2 py-0.5 text-[10px] font-medium tracking-wide text-text-secondary uppercase">
            <RiSlashCommands2 size={10} />
            <span>Commands</span>
          </div>
          <div className="max-h-48 overflow-y-auto">
            {filteredCommands.map((command, index) => {
              const active = index === activeCommandIndex
              return (
                <button
                  key={command.id}
                  aria-selected={active}
                  className={cx(
                    "flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors",
                    active
                      ? variant === "mobile"
                        ? "bg-background-tertiary-default text-text-primary"
                        : "bg-background-tertiary-default text-text-primary"
                      : variant === "mobile"
                        ? "text-text-primary hover:bg-background-secondary-hover"
                        : "text-text-primary hover:bg-background-tertiary-default/50",
                  )}
                  data-active={active ? "true" : undefined}
                  data-slash-command={command.name}
                  role="option"
                  type="button"
                  onMouseDown={(event) => {
                    event.preventDefault()
                    selectCommand(command)
                  }}
                  onMouseEnter={() => {
                    setActiveCommandIndex(index)
                  }}
                >
                  <span className="font-mono text-[12px] font-medium text-accent-600">/{command.name}</span>
                  <span className="truncate text-[11px] text-text-secondary">{command.description}</span>
                </button>
              )
            })}
          </div>
        </motion.div>
      ) : null}
    </AnimatePresence>
  )
}

export function PromptInputBody({ className, ...props }: ComponentProps<"div">) {
  return <div className={cx("flex min-w-0 flex-1 flex-col", className)} data-slot="prompt-input-body" {...props} />
}

export type PromptInputAttachmentsProps = Omit<ComponentProps<"div">, "children"> & {
  children?: (attachment: PromptInputAttachmentFile) => ReactNode
}

export function PromptInputAttachments({
  className,
  children,
}: PromptInputAttachmentsProps) {
  const { files, variant } = usePromptInputContext()

  return (
    <AnimatePresence initial={false}>
      {files.length > 0 ? (
        <motion.div
          key="attachments-strip"
          animate={{ opacity: 1, height: "auto" }}
          className="overflow-hidden"
          data-slot="prompt-input-attachments"
          exit={{ opacity: 0, height: 0 }}
          initial={{ opacity: 0, height: 0 }}
          transition={CHIP_TRANSITION}
        >
          <div
            className={cx(
              "flex flex-wrap items-center gap-1.5 px-3 pt-2.5 pb-1",
              variant === "mobile" && "px-3 pt-2.5 pb-0.5",
              className,
            )}
          >
            <AnimatePresence initial={false}>
              {files.map((attachment) =>
                children ? (
                  <motion.div
                    key={attachment.id}
                    animate={{ opacity: 1, scale: 1 }}
                    exit={{ opacity: 0, scale: 0.9 }}
                    initial={{ opacity: 0, scale: 0.92 }}
                    layout
                    transition={CHIP_TRANSITION}
                  >
                    {children(attachment)}
                  </motion.div>
                ) : (
                  <PromptInputAttachment key={attachment.id} data={attachment} />
                ),
              )}
            </AnimatePresence>
          </div>
        </motion.div>
      ) : null}
    </AnimatePresence>
  )
}

type PromptInputAttachmentProps = {
  data: PromptInputAttachmentFile
  className?: string
}

function PromptInputAttachment({ data, className }: PromptInputAttachmentProps) {
  const { removeFile, variant } = usePromptInputContext()
  const isImage = data.mediaType.startsWith("image/") && data.url.length > 0
  const isVideo = isVideoAttachment(data)
  const kind = isImage ? "image" : isVideo ? "video" : "file"

  return (
    <motion.div
      animate={{ opacity: 1, scale: 1 }}
      className={cx(
        "group/attachment flex max-w-60 items-center gap-1.5 rounded-lg border px-2 py-1 text-xs",
        variant === "mobile"
          ? "border-separator-border bg-background-tertiary-default text-text-primary"
          : "border-separator-border bg-background-tertiary-default/70 text-text-primary",
        className,
      )}
      data-attachment-kind={kind}
      data-slot="prompt-input-attachment"
      exit={{ opacity: 0, scale: 0.9 }}
      initial={{ opacity: 0, scale: 0.92 }}
      layout
      transition={CHIP_TRANSITION}
    >
      {isImage ? (
        <img
          alt={data.name}
          className="size-5 shrink-0 rounded object-cover"
          src={data.url}
        />
      ) : isVideo ? (
        data.url.length > 0 ? (
          <span className="relative flex size-7 shrink-0 items-center justify-center overflow-hidden rounded bg-background-tertiary-default">
            <video
              aria-hidden="true"
              className="size-full object-cover"
              muted
              playsInline
              preload="metadata"
              src={data.url}
            />
            <span className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/30 text-white">
              <RiPlayLine size={10} />
            </span>
          </span>
        ) : (
          <span className="flex size-5 shrink-0 items-center justify-center rounded bg-background-tertiary-default text-text-secondary">
            <RiPlayLine size={10} />
          </span>
        )
      ) : (
        <RiFileTextLine className="shrink-0 text-text-secondary" size={13} />
      )}
      <span className="min-w-0 truncate font-medium" title={data.name}>
        {data.name}
      </span>
      <span className="shrink-0 text-[10px] text-text-secondary">
        {formatAttachmentSize(data.size)}
      </span>
      <button
        aria-label={`Remove ${data.name}`}
        className={cx(
          "flex size-4 shrink-0 items-center justify-center rounded-sm transition-colors",
          variant === "mobile"
            ? "text-text-tertiary hover:bg-background-tertiary-default hover:text-text-primary"
            : "text-text-secondary hover:bg-background-tertiary-default hover:text-text-primary",
        )}
        data-remove-attachment={data.name}
        type="button"
        onClick={() => {
          removeFile(data.id)
        }}
      >
        <RiCloseLine size={11} />
      </button>
    </motion.div>
  )
}

export type PromptInputTextareaProps = Omit<ComponentProps<"textarea">, "value" | "onChange"> & {
  maxHeightPx?: number
}

export function PromptInputTextarea({
  className,
  maxHeightPx,
  onKeyDown,
  onPaste,
  placeholder = "What would you like to know?",
  ref,
  rows = 1,
  ...props
}: PromptInputTextareaProps) {
  const {
    text,
    setText,
    disabled,
    submit,
    addFiles,
    textareaRef,
    slashOpen,
    filteredCommands,
    activeCommandIndex,
    setActiveCommandIndex,
    selectCommand,
    dismissSlash,
    cycleHistoryUp,
    cycleHistoryDown,
    menuId,
    variant,
  } = usePromptInputContext()

  const limit = maxHeightPx ?? (variant === "mobile" ? 128 : 192)

  useLayoutEffect(() => {
    const el = textareaRef.current
    if (!el) return
    el.style.height = "auto"
    const nextHeight = Math.min(el.scrollHeight, limit)
    el.style.height = `${String(nextHeight)}px`
  }, [limit, text, textareaRef])

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    onKeyDown?.(event)
    if (event.defaultPrevented) return
    if (event.nativeEvent.isComposing || event.key === "Process") return

    if (slashOpen) {
      if (event.key === "ArrowDown") {
        event.preventDefault()
        setActiveCommandIndex((activeCommandIndex + 1) % filteredCommands.length)
        return
      }
      if (event.key === "ArrowUp") {
        event.preventDefault()
        setActiveCommandIndex(
          (activeCommandIndex - 1 + filteredCommands.length) % filteredCommands.length,
        )
        return
      }
      if (event.key === "Tab" || shouldSubmitOnPromptKeyDown(event)) {
        const chosen = filteredCommands[activeCommandIndex]
        if (chosen !== undefined) {
          event.preventDefault()
          selectCommand(chosen)
          return
        }
      }
      if (event.key === "Escape") {
        event.preventDefault()
        dismissSlash()
        return
      }
    }

    if (event.key === "ArrowUp" && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey) {
      const start = event.currentTarget.selectionStart
      if (cycleHistoryUp(start)) {
        event.preventDefault()
        return
      }
    }

    if (event.key === "ArrowDown" && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey) {
      const end = event.currentTarget.selectionEnd
      if (cycleHistoryDown(end)) {
        event.preventDefault()
        return
      }
    }

    if (shouldSubmitOnPromptKeyDown(event)) {
      event.preventDefault()
      submit()
    }
  }

  const handlePaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    onPaste?.(event)
    if (event.defaultPrevented) return
    if (event.clipboardData.files.length > 0) {
      event.preventDefault()
      addFiles(event.clipboardData.files)
      return
    }
    const itemFiles: File[] = []
    for (const item of Array.from(event.clipboardData.items)) {
      if (item.kind !== "file") continue
      const file = item.getAsFile()
      if (file !== null) itemFiles.push(file)
    }
    if (itemFiles.length > 0) {
      event.preventDefault()
      addFiles(itemFiles)
    }
  }

  return (
    <textarea
      ref={(node) => {
        textareaRef.current = node
        if (typeof ref === "function") ref(node)
        else if (ref !== undefined && ref !== null) ref.current = node
      }}
      aria-autocomplete={slashOpen ? "list" : undefined}
      aria-controls={slashOpen ? menuId : undefined}
      aria-expanded={slashOpen ? true : undefined}
      className={cx(
        "block w-full shrink-0 resize-none overflow-y-auto bg-transparent outline-none select-text disabled:cursor-not-allowed disabled:opacity-45",
        variant === "mobile"
          ? "max-h-32 min-h-9 py-2 text-[15px] leading-5 text-text-primary placeholder:text-text-tertiary"
          : variant === "pill"
            ? "max-h-48 min-h-9 px-2 py-1.5 text-[14px] leading-6 text-text-primary placeholder:text-text-secondary"
            : "max-h-48 min-h-12 px-3.5 pt-3 pb-1.5 text-[13.5px] leading-5 text-text-primary placeholder:text-text-secondary",
        className,
      )}
      data-slot="prompt-input-textarea"
      disabled={disabled}
      placeholder={placeholder}
      rows={rows}
      value={text}
      onChange={(event) => {
        setText(event.target.value)
      }}
      onKeyDown={handleKeyDown}
      onPaste={handlePaste}
      {...props}
    />
  )
}

export function PromptInputToolbar({ className, children }: { className?: string; children?: ReactNode }) {
  const { variant } = usePromptInputContext()
  return (
    <motion.div
      animate={{ opacity: 1, y: 0 }}
      className={cx(
        "flex items-center justify-between gap-2",
        variant === "mobile" ? "px-2 pb-1.5" : variant === "pill" ? "gap-1.5 p-0" : "px-2.5 pt-1 pb-2.5",
        className,
      )}
      data-slot="prompt-input-toolbar"
      initial={{ opacity: 0.85, y: 2 }}
      transition={{ duration: 0.16, ease: "easeOut" }}
    >
      {children}
    </motion.div>
  )
}

export function PromptInputTools({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      className={cx("flex min-w-0 items-center gap-1.5", className)}
      data-slot="prompt-input-tools"
      {...props}
    />
  )
}

export type PromptInputButtonProps = ComponentProps<typeof Button> & {
  active?: boolean
}

export function PromptInputButton({
  className,
  variant = "quiet",
  size = "small",
  type = "button",
  active = false,
  ...props
}: PromptInputButtonProps) {
  return (
    <Button
      className={cx(
        "size-8 shrink-0 p-0 text-text-secondary transition-colors hover:text-text-primary",
        active && "bg-background-tertiary-default text-text-primary",
        className,
      )}
      data-active={active ? "true" : undefined}
      data-slot="prompt-input-button"
      size={size}
      type={type}
      variant={variant}
      {...props}
    />
  )
}

export function PromptInputAttachButton({
  className,
  icon,
  size = "small",
  ...props
}: Omit<PromptInputButtonProps, "onClick"> & { icon?: ReactNode }) {
  const { openFileDialog, disabled, files } = usePromptInputContext()
  return (
    <PromptInputButton
      active={files.length > 0}
      aria-label="Attach files"
      className={className}
      data-prompt-attach
      disabled={disabled}
      size={size}
      title="Attach files"
      onClick={openFileDialog}
      {...props}
    >
      {icon ?? <RiAttachment2 size={14} />}
    </PromptInputButton>
  )
}

export function PromptInputSlashButton({
  className,
  size = "small",
  ...props
}: Omit<PromptInputButtonProps, "onClick">) {
  const { commands, disabled, slashOpen, setText, textareaRef } = usePromptInputContext()
  if (commands.length === 0) return null
  return (
    <PromptInputButton
      active={slashOpen}
      aria-label="Slash commands"
      className={className}
      data-prompt-slash
      disabled={disabled}
      size={size}
      title="Slash commands (/)"
      onClick={() => {
        setText("/")
        requestAnimationFrame(() => {
          const el = textareaRef.current
          if (!el) return
          el.focus()
          el.setSelectionRange(1, 1)
        })
      }}
      {...props}
    >
      <RiSlashCommands2 size={14} />
    </PromptInputButton>
  )
}

export type PromptInputQueueButtonProps = Omit<ComponentProps<typeof Button>, "type"> & {
  queueLabel?: string
}

export function PromptInputQueueButton({
  className,
  queueLabel = "Queue",
  size = "small",
  variant = "secondary",
  onClick,
  ...props
}: PromptInputQueueButtonProps) {
  const { busy, canSubmit, disabled, submit, variant: layoutVariant } = usePromptInputContext()
  if (!busy || !canSubmit || disabled) return null

  return (
    <Button
      aria-label={queueLabel}
      className={cx(
        "shrink-0 transition-all duration-150 active:scale-95",
        layoutVariant === "mobile"
          ? "h-9 gap-1 rounded-full px-3 text-body-2-medium"
          : layoutVariant === "pill"
            ? "gap-1.5 rounded-full px-3"
            : "gap-1 px-2.5",
        className,
      )}
      data-composer-queue=""
      data-slot="prompt-input-queue"
      leadingIcon={RiArrowUpLine}
      size={layoutVariant === "mobile" ? "medium" : size}
      variant={layoutVariant === "mobile" ? "primary" : variant}
      onClick={(event) => {
        onClick?.(event)
        if (!event.defaultPrevented) submit("queue")
      }}
      {...props}
    >
      <span>{queueLabel}</span>
    </Button>
  )
}

export type PromptInputSteerButtonProps = Omit<ComponentProps<typeof Button>, "type"> & {
  steerLabel?: string
}

export function PromptInputSteerButton({
  className,
  steerLabel = "Steer",
  size = "small",
  onClick,
  ...props
}: PromptInputSteerButtonProps) {
  const { busy, canSubmit, disabled, submit, variant: layoutVariant } = usePromptInputContext()
  if (!busy || !canSubmit || disabled) return null

  return (
    <Button
      aria-label={steerLabel}
      className={cx(
        "shrink-0 transition-all duration-150 active:scale-95",
        layoutVariant === "mobile"
          ? "h-9 gap-1 rounded-full px-3 text-body-2-medium"
          : layoutVariant === "pill"
            ? "gap-1.5 rounded-full px-3"
            : "gap-1 px-2.5",
        className,
      )}
      data-composer-steer=""
      data-slot="prompt-input-steer"
      leadingIcon={RiSteering2Line}
      size={layoutVariant === "mobile" ? "medium" : size}
      title="Stop the current reply and send this now"
      variant="secondary"
      onClick={(event) => {
        onClick?.(event)
        if (!event.defaultPrevented) submit("steer")
      }}
      {...props}
    >
      <span>{steerLabel}</span>
    </Button>
  )
}

export type PromptInputSubmitProps = Omit<ComponentProps<typeof Button>, "type"> & {
  status?: PromptInputStatus
  busy?: boolean
  onStop?: () => void
  stopLabel?: string
  sendLabel?: string
}

function shouldSubmitOnPromptKeyDown(event: {
  key: string
  shiftKey: boolean
  altKey: boolean
  isComposing?: boolean
  nativeEvent?: { isComposing?: boolean }
}): boolean {
  if (event.isComposing === true || event.nativeEvent?.isComposing === true || event.key === "Process") {
    return false
  }
  return event.key === "Enter" && !event.shiftKey && !event.altKey
}

function composeSubmitClick<E extends { preventDefault: () => void }>(
  showStop: boolean,
  onStop: (() => void) | undefined,
  onClick: ((event: E) => void) | undefined,
): (event: E) => void {
  return (event) => {
    onClick?.(event)
    if (showStop && onStop !== undefined) {
      event.preventDefault()
      onStop()
    }
  }
}

export function PromptInputSubmit({
  className,
  status = "ready",
  busy: busyProp,
  onStop,
  stopLabel = "Stop",
  sendLabel = "Send",
  disabled: disabledProp,
  onClick,
  size = "small",
  variant = "primary",
  children,
  ...props
}: PromptInputSubmitProps) {
  const { canSubmit, busy: contextBusy, disabled: contextDisabled, variant: layoutVariant } =
    usePromptInputContext()
  const isBusy = busyProp ?? (contextBusy || status === "submitted" || status === "streaming")
  const showStop = isBusy && onStop !== undefined
  const isDisabled = showStop
    ? (disabledProp ?? contextDisabled)
    : (disabledProp ?? (contextDisabled || !canSubmit))

  const stateKey = status === "submitted" ? "submitted" : showStop ? "stop" : "send"

  return (
    <Button
      aria-busy={status === "submitted" ? true : undefined}
      aria-label={showStop ? stopLabel : sendLabel}
      className={cx(
        "shrink-0 p-0 transition-all duration-150 active:scale-95",
        layoutVariant === "mobile" || layoutVariant === "pill" ? "size-9" : "size-8",
        layoutVariant === "mobile"
          ? showStop
            ? "rounded-full bg-button-danger text-text-white hover:bg-button-danger/90"
            : canSubmit
              ? "rounded-full bg-foreground-full text-background-full hover:bg-foreground-full/90"
              : "rounded-full bg-background-tertiary-default text-text-tertiary"
          : layoutVariant === "pill"
            ? showStop
              ? "rounded-full bg-background-tertiary-default text-text-primary hover:bg-button-danger hover:text-text-white"
              : "rounded-full bg-foreground-full text-background-full hover:bg-foreground-full/90"
            : showStop
              ? "bg-button-danger text-text-white hover:bg-button-danger/90"
              : "",
        className,
      )}
      data-composer-send={showStop ? undefined : ""}
      data-composer-stop={showStop ? "" : undefined}
      data-slot="prompt-input-submit"
      data-status={status}
      disabled={isDisabled}
      size={layoutVariant === "mobile" || layoutVariant === "pill" ? "medium" : size}
      type={showStop ? "button" : "submit"}
      variant={layoutVariant === "mobile" || layoutVariant === "pill" ? "quiet" : variant}
      {...props}
      onClick={composeSubmitClick(showStop, onStop, onClick)}
    >
      {children ?? (
        <AnimatePresence initial={false} mode="wait">
          <motion.span
            key={stateKey}
            animate={{ opacity: 1, scale: 1 }}
            className="flex items-center justify-center"
            exit={{ opacity: 0, scale: 0.72 }}
            initial={{ opacity: 0, scale: 0.72 }}
            transition={BUTTON_MORPH_TRANSITION}
          >
            {status === "submitted" ? (
              <SpinnerGlyph className="text-current" size="sm" />
            ) : showStop ? (
              <RiStopFill size={layoutVariant === "mobile" || layoutVariant === "pill" ? 13 : 12} />
            ) : (
              <RiArrowUpLine size={layoutVariant === "mobile" || layoutVariant === "pill" ? 17 : 14} />
            )}
          </motion.span>
        </AnimatePresence>
      )}
    </Button>
  )
}