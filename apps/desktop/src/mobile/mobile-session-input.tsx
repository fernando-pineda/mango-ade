import {
  formatTerminalFallbackAttachments,
  splitNativeAttachmentPaths,
} from "@/components/ai-elements/prompt-attachments"
import type { PromptInputCommand, PromptInputMessage } from "@/components/ai-elements/prompt-input"
import { pasteFiles, sendInput } from "@/lib/ipc"
import { report } from "@/lib/report"
import type { SessionEntry } from "@/state/places"
import { bracketedPasteEnabled } from "@/terminal/warm-terminals"

import { MobileComposer, type ComposerAction } from "./mobile-composer"
import { enqueueTerminalSend, encodeTouchKey, submitTerminalPrompt } from "./mobile-places"

const SESSION_COMMANDS: readonly PromptInputCommand[] = [
  { id: "clear", name: "clear", description: "Clear terminal output", insert: "/clear" },
  { id: "help", name: "help", description: "Show available commands", insert: "/help" },
  { id: "compact", name: "compact", description: "Compact conversation context", insert: "/compact" },
  { id: "status", name: "status", description: "Check current session status", insert: "/status" },
  { id: "plan", name: "plan", description: "Draft a step-by-step plan", insert: "/plan " },
  { id: "review", name: "review", description: "Review pending code changes", insert: "/review " },
]

export function MobileSessionInput({
  entry,
  name,
  offline,
  actions,
}: {
  entry: SessionEntry
  name: string
  offline: boolean
  actions?: readonly ComposerAction[]
}) {
  const { place } = entry
  const { id, running } = entry.session
  return (
    <MobileComposer
      actions={actions}
      commands={SESSION_COMMANDS}
      disabled={!running || offline}
      placeholder={offline ? "Offline — waiting to reconnect" : running ? `Message ${name}` : "Session ended"}
      showTouchKeys
      onSubmit={async ({ text, files }: PromptInputMessage) => {
        const parts: string[] = []
        if (files.length > 0) {
          const { nativePaths, fallbackFiles } = splitNativeAttachmentPaths(files)
          if (nativePaths.length > 0) {
            const pasted = await pasteFiles(place, id, nativePaths, () => {}).catch((failure: unknown) => {
              report(failure)
              return ""
            })
            if (pasted.trim().length > 0) parts.push(pasted.trim())
          }
          if (fallbackFiles.length > 0) {
            const fallback = formatTerminalFallbackAttachments(fallbackFiles)
            if (fallback.length > 0) parts.push(fallback)
          }
        }
        if (text.length > 0) parts.push(text)
        const combined = parts.join(" ").trim()
        if (combined.length === 0) return
        const bracketed = bracketedPasteEnabled(entry.key)
        enqueueTerminalSend(entry.key, () =>
          submitTerminalPrompt((bytes) => sendInput(place, id, bytes), combined, bracketed),
        ).catch(report)
      }}
      onTouchKey={(key) => {
        enqueueTerminalSend(entry.key, () => sendInput(place, id, encodeTouchKey(key.sequence))).catch(report)
      }}
    />
  )
}
