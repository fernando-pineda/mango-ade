import { RiAddLine } from "@remixicon/react"
import { AnimatePresence, motion } from "motion/react"
import { useState, type ReactNode } from "react"

import { PromptInputMentionField } from "@/bots/agent-mention-input"
import type { AgentSuggestion } from "@/bots/agent-mentions"
import type { PlaceId } from "@/lib/ipc"
import { ComposerAttachmentTiles } from "@/bots/composer-attachments"
import type { PromptInputAttachmentFile } from "@/components/ai-elements/prompt-attachments"
import {
  PromptInput,
  PromptInputAttachButton,
  PromptInputAttachments,
  PromptInputBody,
  PromptInputButton,
  PromptInputSlashButton,
  PromptInputSubmit,
  PromptInputTextarea,
  PromptInputToolbar,
  PromptInputTools,
  type PromptInputCommand,
  type PromptInputMessage,
  type PromptInputStatus,
} from "@/components/ai-elements/prompt-input"
import { cx } from "@/utils/cx"

import { TOUCH_KEYS, type TouchKey } from "./mobile-places"
import { useKeyboardInset } from "./mobile-viewport"

export type ComposerAction = {
  id: string
  label: string
  icon: ReactNode
  destructive?: boolean
  disabled?: boolean
  onSelect: () => void
}

export function MobileComposer({
  placeholder,
  value,
  onValueChange,
  files,
  onFilesChange,
  disabled = false,
  busy = false,
  stopDisabled = false,
  allowSubmitWhileBusy = false,
  status = "ready",
  showTouchKeys = false,
  defaultSheetOpen = false,
  actions = [],
  commands = [],
  initialHistory = [],
  tools = null,
  beforeSubmit = null,
  attachmentTiles = false,
  attachments = true,
  mentions,
  above = null,
  frame,
  field,
  submit = true,
  onSubmit,
  onStop,
  onTouchKey,
}: {
  placeholder: string
  value?: string
  onValueChange?: (value: string) => void
  files?: readonly PromptInputAttachmentFile[]
  onFilesChange?: (files: readonly PromptInputAttachmentFile[]) => void
  disabled?: boolean
  busy?: boolean
  stopDisabled?: boolean
  allowSubmitWhileBusy?: boolean
  status?: PromptInputStatus
  showTouchKeys?: boolean
  defaultSheetOpen?: boolean
  actions?: readonly ComposerAction[]
  commands?: readonly PromptInputCommand[]
  initialHistory?: readonly string[]
  tools?: ReactNode
  beforeSubmit?: ReactNode
  attachmentTiles?: boolean
  attachments?: boolean
  mentions?: { place: PlaceId; suggestions: readonly AgentSuggestion[] | null }
  above?: ReactNode
  frame?: (input: ReactNode) => ReactNode
  field?: ReactNode
  submit?: boolean
  onSubmit: (message: PromptInputMessage) => void | Promise<void>
  onStop?: () => void
  onTouchKey?: (key: TouchKey) => void
}) {
  const [sheetOpen, setSheetOpen] = useState(defaultSheetOpen)
  const keyboardInset = useKeyboardInset()
  const hasSheet = showTouchKeys || actions.length > 0
  const viewportLocked =
    typeof document !== "undefined" && document.documentElement.dataset.mobileShell === "true"

  const paddingBottom = viewportLocked
    ? keyboardInset > 40
      ? "8px"
      : "max(env(safe-area-inset-bottom, 0px), 12px)"
    : keyboardInset > 0
      ? `${String(keyboardInset + 8)}px`
      : "max(env(safe-area-inset-bottom, 0px), 12px)"

  const floatingSheet = (
    <AnimatePresence initial={false}>
      {sheetOpen && hasSheet ? (
        <motion.div
          key="composer-sheet"
          animate={{ opacity: 1, y: 0, scale: 1 }}
          className="absolute right-0 bottom-full left-0 z-20 mb-2 overflow-hidden rounded-2xl border border-separator-border bg-background-primary-default p-3 shadow-dropdown"
          data-slot="mobile-composer-sheet"
          exit={{ opacity: 0, y: 10, scale: 0.98 }}
          initial={{ opacity: 0, y: 10, scale: 0.98 }}
          transition={{ type: "spring", stiffness: 460, damping: 36 }}
        >
          {showTouchKeys && onTouchKey ? (
            <div className={cx(actions.length > 0 && "mb-3 border-b border-separator-border pb-3")}>
              <p className="mb-2 px-0.5 text-caption-2-medium tracking-wide text-text-tertiary uppercase">Terminal keys</p>
              <div className="grid grid-cols-6 gap-1.5">
                {TOUCH_KEYS.map((item) => (
                  <button
                    key={item.id}
                    className="flex h-9 items-center justify-center rounded-xl border border-separator-border bg-background-tertiary-default text-caption-1-medium text-text-primary transition-colors active:bg-background-tertiary-hover"
                    data-touch-key={item.id}
                    type="button"
                    onClick={() => {
                      onTouchKey(item)
                    }}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>
          ) : null}
          {actions.length > 0 ? (
            <div className="flex flex-wrap gap-1.5">
              {actions.map((action) => (
                <button
                  key={action.id}
                  className={cx(
                    "flex h-9 items-center gap-2 rounded-xl border border-separator-border bg-background-tertiary-default px-3 text-body-2-medium transition-colors active:bg-background-tertiary-hover disabled:pointer-events-none disabled:opacity-40",
                    action.destructive ? "text-text-destructive" : "text-text-primary",
                  )}
                  data-composer-action={action.id}
                  disabled={action.disabled}
                  type="button"
                  onClick={() => {
                    setSheetOpen(false)
                    action.onSelect()
                  }}
                >
                  {action.icon}
                  <span>{action.label}</span>
                </button>
              ))}
            </div>
          ) : null}
        </motion.div>
      ) : null}
    </AnimatePresence>
  )

  return (
    <div
      className="relative shrink-0 bg-background-full px-3 pt-2 tablet:px-[max(0.75rem,calc((100%-48rem)/2))]"
      data-slot="mobile-composer"
      style={{ paddingBottom }}
    >
      {above}
      {(frame ?? ((input: ReactNode) => input))(
        <PromptInput
          allowSubmitWhileBusy={allowSubmitWhileBusy}
          beforeForm={floatingSheet}
          busy={busy}
          className={frame === undefined ? undefined : "bg-transparent"}
          commands={commands}
          disabled={disabled}
          files={files}
          initialHistory={initialHistory}
          value={value}
          variant="mobile"
          onSubmit={(message) => {
            setSheetOpen(false)
            return onSubmit(message)
          }}
          onFilesChange={onFilesChange}
          onValueChange={onValueChange}
        >
          <PromptInputBody>
            {attachmentTiles ? <ComposerAttachmentTiles /> : <PromptInputAttachments />}
            {field ?? (mentions === undefined ? (
              <PromptInputTextarea
                aria-label={placeholder}
                className="px-3.5 pt-2.5 pb-1"
                enterKeyHint="send"
                maxHeightPx={128}
                placeholder={placeholder}
              />
            ) : (
              <PromptInputMentionField
                touch
                ariaLabel={placeholder}
                className="px-3.5 pt-2.5 pb-1"
                place={mentions.place}
                placeholder={placeholder}
                suggestions={mentions.suggestions}
              />
            ))}
          </PromptInputBody>
          <PromptInputToolbar className="px-2 pt-0.5 pb-2">
            <PromptInputTools className="gap-1">
              {hasSheet ? (
                <PromptInputButton
                  active={sheetOpen}
                  aria-expanded={sheetOpen}
                  aria-label={sheetOpen ? "Close quick actions" : "Open quick actions"}
                  className={cx(
                    "size-8 rounded-full text-text-primary hover:bg-background-tertiary-default hover:text-text-primary active:scale-95",
                    sheetOpen && "rotate-45 bg-background-tertiary-default text-text-primary",
                  )}
                  data-composer-toggle
                  size="small"
                  onClick={() => {
                    setSheetOpen((open) => !open)
                  }}
                >
                  <RiAddLine size={17} />
                </PromptInputButton>
              ) : null}
              {attachments ? (
                <PromptInputAttachButton
                  className="size-8 rounded-full text-text-secondary hover:bg-background-tertiary-default hover:text-text-primary"
                  size="small"
                />
              ) : null}
              <PromptInputSlashButton
                className="size-8 rounded-full text-text-secondary hover:bg-background-tertiary-default hover:text-text-primary"
                size="small"
              />
              {tools}
            </PromptInputTools>
            <div className="flex shrink-0 items-center gap-1.5">
              {beforeSubmit}
              {submit ? (
                <PromptInputSubmit
                  busy={busy}
                  disabled={busy && stopDisabled ? true : undefined}
                  sendLabel="Send message"
                  status={status}
                  stopLabel="Stop response"
                  onStop={onStop}
                />
              ) : null}
            </div>
          </PromptInputToolbar>
        </PromptInput>,
      )}
    </div>
  )
}