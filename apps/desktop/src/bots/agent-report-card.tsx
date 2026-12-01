import { BellIcon } from "@/components/animate-ui/icons/bell"
import { TerminalIcon } from "@/components/animate-ui/icons/terminal"
import { Markdown } from "@/components/markdown"
import { Badge } from "@/components/ui/badge"
import { cn } from "@/lib/utils"

import type { BotUIMessage } from "./chunks"

function reportText(message: BotUIMessage): string {
  return message.parts
    .filter((part) => part.type === "text")
    .map((part) => part.text)
    .join("\n")
}

function formatTime(sentAtMs: number): { short: string; full: string } {
  const date = new Date(sentAtMs)
  if (Number.isNaN(date.getTime())) return { short: "", full: "" }
  return {
    short: new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" }).format(date),
    full: date.toLocaleString(),
  }
}

export function AgentReportCard({
  message,
  tone = "default",
}: {
  message: BotUIMessage
  tone?: "default" | "mobile"
}) {
  const agent = message.metadata?.agent
  const text = reportText(message)
  const sentAtMs = message.metadata?.sentAtMs
  const time = sentAtMs === undefined ? null : formatTime(sentAtMs)
  const label = agent ? (agent.name.trim() === "" ? `Agent #${String(agent.session)}` : agent.name) : "System"

  return (
    <div
      className={cn(
        "flex flex-col gap-2 rounded-xl border px-3.5 py-2.5 text-sm",
        tone === "mobile"
          ? "border-amber-500/30 bg-amber-500/10 text-white"
          : "border-amber-500/30 bg-amber-500/5 text-foreground",
      )}
      data-agent-session={agent === undefined ? undefined : String(agent.session)}
      data-slot="agent-report"
      role="status"
    >
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="inline-flex items-center gap-1.5 font-medium">
          {agent ? <TerminalIcon className="shrink-0 text-amber-500" size={14} /> : <BellIcon className="shrink-0 text-amber-500" size={14} />}
          <span>{label}</span>
        </span>
        {agent ? (
          <Badge className="font-mono text-[10px]" variant="secondary">
            #{agent.session}
          </Badge>
        ) : null}
        <Badge
          className={cn(
            "border-amber-500/35 text-[10px]",
            tone === "mobile" ? "bg-amber-500/15 text-amber-300" : "bg-amber-500/10 text-amber-700 dark:text-amber-300",
          )}
          variant="outline"
        >
          Agent report
        </Badge>
        {time && time.short !== "" ? (
          <time
            className={cn(
              "ml-auto text-[11px] tabular-nums",
              tone === "mobile" ? "text-white/50" : "text-muted-foreground",
            )}
            dateTime={new Date(sentAtMs ?? 0).toISOString()}
            title={time.full}
          >
            {time.short}
          </time>
        ) : null}
      </div>
      <div className={cn("min-w-0 break-words", tone === "mobile" ? "text-[13px] text-white/90" : "text-[13px]")}>
        <Markdown>{text}</Markdown>
      </div>
    </div>
  )
}
