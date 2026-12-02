import { AnimatePresence, motion } from "motion/react"
import { useState, type ReactNode } from "react"

import { PlusIcon } from "@/components/animate-ui/icons/plus"
import {
  PromptInput,
  PromptInputAttachButton,
  PromptInputAttachments,
  PromptInputBody,
  PromptInputButton,
  PromptInputQueueButton,
  PromptInputSlashButton,
  PromptInputSubmit,
  PromptInputTextarea,
  PromptInputToolbar,
  PromptInputTools,
  type PromptInputCommand,
  type PromptInputMessage,
  type PromptInputStatus,
} from "@/components/ai-elements/prompt-input"
import { cn } from "@/lib/utils"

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
  onSubmit,
  onStop,
  onTouchKey,
}: {
  placeholder: string
  value?: string
  onValueChange?: (value: string) => void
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
          className="absolute right-0 bottom-full left-0 z-20 mb-2 overflow-hidden rounded-2xl border border-white/[0.11] bg-[#121215]/95 p-3 shadow-2xl backdrop-blur-md"
          data-slot="mobile-composer-sheet"
          exit={{ opacity: 0, y: 10, scale: 0.98 }}
          initial={{ opacity: 0, y: 10, scale: 0.98 }}
          transition={{ type: "spring", stiffness: 460, damping: 36 }}
        >
          {showTouchKeys && onTouchKey ? (
            <div className={cn(actions.length > 0 && "mb-3 border-b border-white/[0.08] pb-3")}>
              <p className="mb-2 px-0.5 text-[11px] font-medium tracking-wide text-white/45 uppercase">Terminal keys</p>
              <div className="grid grid-cols-6 gap-1.5">
                {TOUCH_KEYS.map((item) => (
                  <button
                    key={item.id}
                    className="flex h-9 items-center justify-center rounded-xl border border-white/[0.09] bg-white/[0.05] text-[12px] font-medium text-white/90 transition-colors active:bg-white/[0.16]"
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
                  className={cn(
                    "flex h-9 items-center gap-2 rounded-xl border border-white/[0.08] bg-white/[0.04] px-3 text-[13px] font-medium transition-colors active:bg-white/[0.12] disabled:pointer-events-none disabled:opacity-40",
                    action.destructive ? "text-red-400" : "text-white/90",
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
      className="relative shrink-0 bg-black px-3 pt-2"
      data-slot="mobile-composer"
      style={{ paddingBottom }}
    >
      <PromptInput
        allowSubmitWhileBusy={allowSubmitWhileBusy}
        beforeForm={floatingSheet}
        busy={busy}
        commands={commands}
        disabled={disabled}
        initialHistory={initialHistory}
        value={value}
        variant="mobile"
        onSubmit={(message) => {
          setSheetOpen(false)
          return onSubmit(message)
        }}
        onValueChange={onValueChange}
      >
        <PromptInputBody>
          <PromptInputAttachments />
          <PromptInputTextarea
            aria-label={placeholder}
            className="px-3.5 pt-2.5 pb-1"
            enterKeyHint="send"
            maxHeightPx={128}
            placeholder={placeholder}
          />
        </PromptInputBody>
        <PromptInputToolbar className="px-2 pt-0.5 pb-2">
          <PromptInputTools className="gap-1">
            {hasSheet ? (
              <PromptInputButton
                active={sheetOpen}
                aria-expanded={sheetOpen}
                aria-label={sheetOpen ? "Close quick actions" : "Open quick actions"}
                className={cn(
                  "size-8 rounded-full text-white/80 hover:bg-white/[0.08] hover:text-white active:scale-95",
                  sheetOpen && "rotate-45 bg-white/[0.14] text-white",
                )}
                data-composer-toggle
                size="icon"
                onClick={() => {
                  setSheetOpen((open) => !open)
                }}
              >
                <PlusIcon size={17} />
              </PromptInputButton>
            ) : null}
            <PromptInputAttachButton
              className="size-8 rounded-full text-white/75 hover:bg-white/[0.08] hover:text-white"
              size="icon"
            />
            <PromptInputSlashButton
              className="size-8 rounded-full text-white/75 hover:bg-white/[0.08] hover:text-white"
              size="icon"
            />
          </PromptInputTools>
          <div className="flex shrink-0 items-center gap-1.5">
            <PromptInputQueueButton />
            <PromptInputSubmit
              busy={busy}
              disabled={busy && stopDisabled ? true : undefined}
              sendLabel="Send message"
              status={status}
              stopLabel="Stop response"
              onStop={onStop}
            />
          </div>
        </PromptInputToolbar>
      </PromptInput>
    </div>
  )
}