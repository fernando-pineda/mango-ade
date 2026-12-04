import { useState } from "react"

import { cn } from "@/lib/utils"
import { ProgramIcon } from "@/sidebar/programs"

import type { BotUIMessage } from "./chunks"

function eventText(message: BotUIMessage): string {
  return message.parts
    .filter((part) => part.type === "text")
    .map((part) => part.text)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim()
}

export function ChatEventNotice({
  message,
  tone = "default",
}: {
  message: BotUIMessage
  tone?: "default" | "mobile"
}) {
  const [expanded, setExpanded] = useState(false)
  const agent = message.metadata?.agent
  const kind = message.metadata?.kind ?? (agent === undefined ? "compaction" : "agent-report")
  const text = eventText(message)
  const label =
    agent === undefined
      ? "Chat auto-compacted"
      : kind === "scheduled-task"
        ? `Scheduled task ${agent.name} started`
        : `${agent.name.trim() === "" ? `Agent #${String(agent.session)}` : agent.name} sent a message`

  return (
    <div
      className="flex w-full min-w-0 flex-col items-center gap-0.5 py-1 text-center"
      data-agent-session={agent === undefined ? undefined : String(agent.session)}
      data-event-kind={kind}
      data-slot="chat-event"
      role="status"
    >
      <div
        className={cn(
          "inline-flex max-w-full items-center justify-center gap-1.5 text-[12px] leading-4",
          tone === "mobile" ? "text-white/55" : "text-muted-foreground",
        )}
      >
        {agent === undefined ? null : (
          <span className="inline-flex shrink-0 items-center" data-program={agent.program ?? ""}>
            <ProgramIcon program={agent.program} size={13} />
          </span>
        )}
        <span className="truncate">{label}</span>
      </div>
      {text === "" ? null : (
        <button
          aria-expanded={expanded}
          className={cn(
            "max-w-[min(100%,28rem)] cursor-pointer bg-transparent p-0 text-center text-[12px] leading-4 focus-visible:outline-none",
            expanded ? "break-words whitespace-normal" : "truncate",
            tone === "mobile" ? "text-white/40 hover:text-white/60" : "text-muted-foreground/75 hover:text-muted-foreground",
          )}
          title={text}
          type="button"
          onClick={() => {
            setExpanded((current) => !current)
          }}
        >
          {text}
        </button>
      )}
    </div>
  )
}