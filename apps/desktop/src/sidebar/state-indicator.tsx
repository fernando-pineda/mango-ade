import type { CSSProperties } from "react"
import { AgentStatusMark, StatusDot } from "rift-ds"

export type IndicatorState = "working" | "waiting" | "unseen" | "done" | "idle"

const DOT = {
  waiting: { variant: "warning", outline: false },
  unseen: { variant: "info", outline: false },
  done: { variant: "positive", outline: true },
  idle: { variant: "neutral", outline: true },
} as const

const SLOT = { "--icon-size": "var(--icon-size-500)", width: "var(--icon-size)", height: "var(--icon-size)" } as CSSProperties

export function StateIndicator({ state }: { state: IndicatorState }) {
  return (
    <span className="flex shrink-0 items-center justify-center" style={SLOT}>
      {state === "working" ? (
        <AgentStatusMark data-state={state} state="working" />
      ) : (
        <StatusDot decorative data-state={state} outline={DOT[state].outline} size="xs" variant={DOT[state].variant} />
      )}
    </span>
  )
}
