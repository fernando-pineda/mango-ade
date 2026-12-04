import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from "react"
import { getFileKind, type AttachmentItem } from "rift-ds/components/Attachment/fileTypes"
import { filterMentionItems, type MentionItem, type MentionSource } from "rift-ds/components/Mention/mentions"

import {
  attachmentCompressionNoticeStore,
  createAttachment,
  dismissAttachmentCompressionNotice,
  revokeAttachmentUrl,
  shouldSubmitOnPromptKeyDown,
  type PromptInputAttachmentFile,
} from "@/components/ai-elements/prompt-attachments"

import type { BotSlashCommand } from "./commands"

const MAX_HISTORY_ITEMS = 50

function toAttachmentItem(file: PromptInputAttachmentFile): AttachmentItem {
  const kind = getFileKind({ name: file.name, type: file.mediaType })
  const src = file.url === "" ? undefined : file.url
  return { id: file.id, name: file.name, kind, mimeType: file.mediaType, size: file.size, status: "ready", previewSrc: kind === "image" ? src : undefined }
}

function onFirstLine(value: string, caret: number): boolean {
  return !value.slice(0, caret).includes("\n")
}

function onLastLine(value: string, caret: number): boolean {
  return !value.slice(caret).includes("\n")
}

function placeCaret(ref: RefObject<HTMLTextAreaElement | null>, at: "start" | "end") {
  requestAnimationFrame(() => {
    const node = ref.current
    if (node === null) return
    const caret = at === "start" ? 0 : node.value.length
    node.setSelectionRange(caret, caret)
  })
}

export function useBotComposer({
  value,
  onValueChange,
  onSubmit,
  initialHistory,
  commands,
  textareaRef,
  refocus = true,
}: {
  value: string
  onValueChange: (next: string) => void
  onSubmit: (message: { text: string; files: PromptInputAttachmentFile[] }) => void | Promise<void>
  initialHistory: readonly string[]
  commands: readonly BotSlashCommand[]
  textareaRef: RefObject<HTMLTextAreaElement | null>
  refocus?: boolean
}) {
  const [attachments, setAttachments] = useState<PromptInputAttachmentFile[]>([])
  const [history, setHistory] = useState<string[]>(() =>
    initialHistory.filter((entry) => entry.trim().length > 0).slice(-MAX_HISTORY_ITEMS),
  )
  const historyIndex = useRef(-1)
  const holdSubmit = useRef(false)
  const draftBackup = useRef("")
  const attachmentsRef = useRef(attachments)
  const notices = attachmentCompressionNoticeStore.use((items) => items)

  useEffect(() => {
    attachmentsRef.current = attachments
  }, [attachments])

  useEffect(
    () => () => {
      for (const item of attachmentsRef.current) revokeAttachmentUrl(item)
    },
    [],
  )

  const setText = useCallback(
    (next: string) => {
      historyIndex.current = -1
      onValueChange(next)
    },
    [onValueChange],
  )

  const focus = useCallback(() => {
    textareaRef.current?.focus()
  }, [textareaRef])

  const addFiles = useCallback(
    (incoming: readonly File[]) => {
      if (incoming.length === 0) return
      setAttachments((current) => [...current, ...incoming.map(createAttachment)])
      focus()
    },
    [focus],
  )

  const removeFile = useCallback((id: string) => {
    setAttachments((current) => {
      const target = current.find((item) => item.id === id)
      if (target !== undefined) revokeAttachmentUrl(target)
      return current.filter((item) => item.id !== id)
    })
  }, [])

  const submit = useCallback(
    (text: string) => {
      const held = holdSubmit.current
      holdSubmit.current = false
      if (held) return
      const trimmed = text.trim()
      if (trimmed.length === 0 && attachments.length === 0) return
      const outgoing = attachments
      if (trimmed.length > 0) {
        setHistory((prev) => (prev.at(-1) === trimmed ? prev : [...prev.slice(-(MAX_HISTORY_ITEMS - 1)), trimmed]))
      }
      draftBackup.current = ""
      setText("")
      setAttachments([])
      if (refocus) focus()
      void Promise.resolve(onSubmit({ text: trimmed, files: outgoing })).finally(() => {
        for (const item of outgoing) revokeAttachmentUrl(item)
      })
    },
    [attachments, focus, onSubmit, refocus, setText],
  )

  const recall = useCallback(
    (index: number, text: string, caret: "start" | "end") => {
      historyIndex.current = index
      onValueChange(text)
      placeCaret(textareaRef, caret)
    },
    [onValueChange, textareaRef],
  )

  const slashItems = useMemo<MentionItem[]>(
    () => commands.map((command) => ({ id: command.id, label: command.name, description: command.description })),
    [commands],
  )
  const slashOpen = /^\/\S*$/.test(value)
  const slashMatches = slashOpen && filterMentionItems(slashItems, value.slice(1)).length > 0

  const onKeyDown = useCallback(
    (event: KeyboardEvent<HTMLTextAreaElement>) => {
      holdSubmit.current = event.key === "Enter" && !event.shiftKey && !shouldSubmitOnPromptKeyDown(event)
      if (event.nativeEvent.isComposing || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return
      if (slashMatches) return
      const node = event.currentTarget
      const current = historyIndex.current
      if (event.key === "ArrowUp" && history.length > 0 && onFirstLine(value, node.selectionStart)) {
        event.preventDefault()
        if (current === -1) {
          draftBackup.current = value
          recall(history.length - 1, history.at(-1) ?? "", "start")
        } else if (current > 0) {
          recall(current - 1, history[current - 1] ?? "", "start")
        }
        return
      }
      if (event.key === "ArrowDown" && current !== -1 && onLastLine(value, node.selectionEnd)) {
        event.preventDefault()
        if (current < history.length - 1) recall(current + 1, history[current + 1] ?? "", "end")
        else recall(-1, draftBackup.current, "end")
      }
    },
    [history, recall, slashMatches, value],
  )

  const mentions = useMemo<MentionSource[]>(
    () => (slashOpen ? [{ trigger: "/", label: "Commands", items: slashItems }] : []),
    [slashItems, slashOpen],
  )

  const onMentionSelect = useCallback(
    (item: MentionItem) => {
      const command = commands.find((entry) => entry.id === item.id)
      if (command === undefined) return
      setText(command.insert)
      placeCaret(textareaRef, "end")
    },
    [commands, setText, textareaRef],
  )

  return {
    files: useMemo(() => attachments.map(toAttachmentItem), [attachments]),
    hasContent: value.trim().length > 0 || attachments.length > 0,
    notice: notices.length === 0 ? null : notices.map((notice) => notice.message).join(" "),
    dismissNotice: () => {
      dismissAttachmentCompressionNotice()
    },
    onFilesSelected: addFiles,
    onFileRemove: removeFile,
    onKeyDown,
    mentions,
    onMentionSelect,
    onValueChange: setText,
    submit,
  }
}

export function composerProps(composer: ReturnType<typeof useBotComposer>) {
  return {
    context: composer.notice ?? undefined,
    contextClearLabel: "Dismiss compression notice",
    contextIcon: "check_circle",
    contextPlacement: "above",
    enterKeyHint: "send",
    files: composer.files,
    inline: "chat",
    mentions: composer.mentions,
    multiple: true,
    onContextClear: composer.notice === null ? undefined : composer.dismissNotice,
    onFileRemove: composer.onFileRemove,
    onFilesSelected: composer.onFilesSelected,
    onKeyDown: composer.onKeyDown,
    onMentionSelect: composer.onMentionSelect,
    onSubmit: composer.submit,
    onValueChange: composer.onValueChange,
  } as const
}
