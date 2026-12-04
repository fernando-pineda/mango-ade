import { useRef, useState, type ReactNode } from "react"
import { Composer, DropdownMenu, IconButton, Stack } from "rift-ds"

import type { BotSlashCommand } from "@/bots/commands"
import { composerProps, useBotComposer } from "@/bots/use-composer"

import "./mobile.css"
import { TOUCH_KEYS, type TouchKey } from "./mobile-places"
import { useKeyboardInset } from "./mobile-viewport"

export type ComposerAction = {
  id: string
  label: string
  icon: string
  destructive?: boolean
  disabled?: boolean
  onSelect: () => void
}

export function touchKeyItems(onTouchKey: (key: TouchKey) => void) {
  return TOUCH_KEYS.map((key) => ({
    label: key.label,
    closeOnSelect: false,
    onClick: () => {
      onTouchKey(key)
    },
  }))
}

export function MobileComposerDock({ children }: { children: ReactNode }) {
  const keyboardInset = useKeyboardInset()
  const viewportLocked = typeof document !== "undefined" && document.documentElement.dataset.mobileShell === "true"
  const paddingBottom = viewportLocked
    ? keyboardInset > 40
      ? "8px"
      : "max(env(safe-area-inset-bottom, 0px), 12px)"
    : keyboardInset > 0
      ? `${String(keyboardInset + 8)}px`
      : "max(env(safe-area-inset-bottom, 0px), 12px)"

  return (
    <div className="mobile-composer-dock" data-slot="mobile-composer" style={{ paddingBottom }}>
      {children}
    </div>
  )
}

export function MobileComposer({
  placeholder,
  disabled = false,
  actions = [],
  commands = [],
  onSubmit,
  onTouchKey,
}: {
  placeholder: string
  disabled?: boolean
  actions?: readonly ComposerAction[]
  commands?: readonly BotSlashCommand[]
  onSubmit: Parameters<typeof useBotComposer>[0]["onSubmit"]
  onTouchKey?: (key: TouchKey) => void
}) {
  const [draft, setDraft] = useState("")
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const composer = useBotComposer({
    value: draft,
    onValueChange: setDraft,
    onSubmit,
    initialHistory: [],
    commands,
    textareaRef,
    refocus: false,
  })

  return (
    <MobileComposerDock>
      <Composer
        ref={textareaRef}
        {...composerProps(composer)}
        aria-label={placeholder}
        attachButton={false}
        disabled={disabled}
        placeholder={placeholder}
        sendLabel="Send message"
        trailingActions={
          <Stack align="center" direction="row" gap="050">
            {onTouchKey ? (
              <DropdownMenu
                align="end"
                items={[
                  {
                    type: "group",
                    label: "Terminal keys",
                    items: touchKeyItems(onTouchKey),
                  },
                ]}
                trigger={<IconButton data-touch-keys-trigger="" icon="keyboard" label="Terminal keys" variant="tertiary" />}
              />
            ) : null}
            {actions.length > 0 ? (
              <DropdownMenu
                align="end"
                items={actions.map((action) => ({
                  label: action.label,
                  icon: action.icon,
                  destructive: action.destructive,
                  disabled: action.disabled,
                  onClick: action.onSelect,
                }))}
                trigger={<IconButton data-composer-actions-trigger="" icon="more_vert" label="Session actions" variant="tertiary" />}
              />
            ) : null}
          </Stack>
        }
        value={draft}
      />
    </MobileComposerDock>
  )
}
