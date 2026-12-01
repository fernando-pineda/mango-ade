import { AnimatePresence, motion } from "motion/react"
import { useEffect, useRef, useState, type ReactNode } from "react"

import { ArrowUpIcon } from "@/components/animate-ui/icons/arrow-up"
import { PauseIcon } from "@/components/animate-ui/icons/pause"
import { PlusIcon } from "@/components/animate-ui/icons/plus"
import { cn } from "@/lib/utils"

import { TOUCH_KEYS, type TouchKey } from "./mobile-places"
import { useKeyboardInset } from "./mobile-viewport"

export type ComposerAction = {
  id: string
  label: string
  icon: ReactNode
  destructive?: boolean
  onSelect: () => void
}

export function MobileComposer({
  placeholder,
  disabled = false,
  busy = false,
  showTouchKeys = false,
  defaultSheetOpen = false,
  actions = [],
  onSubmit,
  onStop,
  onTouchKey,
}: {
  placeholder: string
  disabled?: boolean
  busy?: boolean
  showTouchKeys?: boolean
  defaultSheetOpen?: boolean
  actions?: readonly ComposerAction[]
  onSubmit: (text: string) => void | Promise<void>
  onStop?: () => void
  onTouchKey?: (key: TouchKey) => void
}) {
  const [text, setText] = useState("")
  const [sheetOpen, setSheetOpen] = useState(defaultSheetOpen)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const keyboardInset = useKeyboardInset()
  const hasSheet = showTouchKeys || actions.length > 0
  const canSend = text.trim() !== "" && !disabled && !busy

  useEffect(() => {
    const el = textareaRef.current
    if (!el) return
    el.style.height = "auto"
    el.style.height = `${String(Math.min(el.scrollHeight, 128))}px`
  }, [text])

  const submit = () => {
    const trimmed = text.trim()
    if (trimmed === "" || disabled || busy) return
    setText("")
    setSheetOpen(false)
    void onSubmit(trimmed)
  }

  return (
    <div
      className="relative shrink-0 bg-black px-3 pt-2"
      data-slot="mobile-composer"
      style={{
        paddingBottom: keyboardInset > 40 ? "8px" : "max(env(safe-area-inset-bottom, 0px), 12px)",
      }}
    >
      <AnimatePresence initial={false}>
        {sheetOpen && hasSheet ? (
          <motion.div
            key="composer-sheet"
            animate={{ opacity: 1, y: 0, scale: 1 }}
            className="absolute right-3 bottom-full left-3 z-20 mb-2 overflow-hidden rounded-2xl border border-white/[0.11] bg-[#121215]/95 p-3 shadow-2xl backdrop-blur-md"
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
                      "flex h-9 items-center gap-2 rounded-xl border border-white/[0.08] bg-white/[0.04] px-3 text-[13px] font-medium transition-colors active:bg-white/[0.12]",
                      action.destructive ? "text-red-400" : "text-white/90",
                    )}
                    data-composer-action={action.id}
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

      <div className="flex items-end gap-2 rounded-[26px] border border-white/[0.13] bg-[#141417] px-2 py-1.5 shadow-[0_8px_28px_rgba(0,0,0,0.65)]">
        {hasSheet ? (
          <button
            aria-expanded={sheetOpen}
            aria-label={sheetOpen ? "Close quick actions" : "Open quick actions"}
            className={cn(
              "flex size-9 shrink-0 items-center justify-center rounded-full text-white/80 transition-all duration-150 active:scale-95",
              sheetOpen ? "rotate-45 bg-white/[0.14] text-white" : "hover:bg-white/[0.08]",
            )}
            data-composer-toggle
            type="button"
            onClick={() => {
              setSheetOpen((open) => !open)
            }}
          >
            <PlusIcon size={18} />
          </button>
        ) : null}

        <textarea
          ref={textareaRef}
          aria-label={placeholder}
          className="max-h-32 min-h-9 flex-1 resize-none bg-transparent py-2 text-[15px] leading-5 text-white placeholder:text-white/40 focus:outline-none disabled:opacity-45 select-text"
          disabled={disabled}
          enterKeyHint="send"
          placeholder={placeholder}
          rows={1}
          value={text}
          onChange={(event) => {
            setText(event.target.value)
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault()
              submit()
            }
          }}
        />

        {busy && onStop ? (
          <button
            aria-label="Stop response"
            className="flex size-9 shrink-0 items-center justify-center rounded-full bg-red-500 text-white transition-transform active:scale-95"
            data-composer-stop
            type="button"
            onClick={onStop}
          >
            <PauseIcon size={16} />
          </button>
        ) : (
          <button
            aria-label="Send message"
            className={cn(
              "flex size-9 shrink-0 items-center justify-center rounded-full transition-all duration-150 active:scale-95",
              canSend ? "bg-white text-black" : "bg-white/[0.1] text-white/30",
            )}
            data-composer-send
            disabled={!canSend}
            type="button"
            onClick={submit}
          >
            <ArrowUpIcon size={17} />
          </button>
        )}
      </div>
    </div>
  )
}
