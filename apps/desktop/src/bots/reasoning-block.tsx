import { RiArrowRightSLine, RiBrainLine } from "@remixicon/react"
import { useState, type CSSProperties } from "react"

import { cx } from "@/utils/cx"

const THINKING_TONE: CSSProperties & { "--bui-agent-thinking-tone": string } = { "--bui-agent-thinking-tone": "var(--color-text-tertiary)" }

export function ReasoningBlock({ text, live, open, onOpenChange }: { text: string; live: boolean; open?: boolean; onOpenChange?: (open: boolean) => void }) {
  const [localOpen, setLocalOpen] = useState(false)
  const expanded = open ?? localOpen
  return (
    <div className="flex max-w-full min-w-0 flex-col" data-part="reasoning">
      <button
        aria-expanded={expanded}
        className="flex w-fit items-center gap-1.5 rounded-md text-caption-1-medium text-text-tertiary outline-none transition-colors hover:text-text-secondary focus-visible:ring-2 focus-visible:ring-border-focus-ring"
        type="button"
        onClick={() => {
          setLocalOpen(!expanded)
          onOpenChange?.(!expanded)
        }}
      >
        <RiBrainLine aria-hidden className="size-3.5" />
        <span className={cx(live && "bui-agent-thinking-label")} style={live ? THINKING_TONE : undefined}>
          {live ? "Thinking" : "Thought"}
        </span>
        <RiArrowRightSLine aria-hidden className={cx("size-3.5 transition-transform", expanded && "rotate-90")} />
      </button>
      {expanded ? (
        <p className="mt-1 border-s-2 border-separator-border ps-3 whitespace-pre-wrap text-body-2-regular text-text-secondary [overflow-wrap:anywhere]">{text}</p>
      ) : null}
    </div>
  )
}
