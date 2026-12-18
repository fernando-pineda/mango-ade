import { useMemo, useState } from "react"

import { AgentAvatar } from "@/components/application/agent-avatar/agent-avatar"
import { cx } from "@/utils/cx"
import { useDocumentVisible } from "@/lib/visibility"
import type { IndicatorState } from "@/sidebar/state-indicator"

import { avatarConfig, isBotActiveAvatarState, type AvatarState } from "./avatar-model"
import type { BotSpec } from "./ipc"

export { isBotActiveAvatarState, type AvatarState } from "./avatar-model"

const WORKING_CYCLES = 3

function useWorkingKey(working: boolean): number | undefined {
  const [turn, setTurn] = useState({ working, key: 1 })
  if (turn.working !== working) setTurn({ working, key: working ? turn.key + 1 : turn.key })
  return working ? turn.key : undefined
}

export function BotAvatar({
  avatar,
  state = "idle",
  still = false,
  size,
  className,
}: {
  avatar: BotSpec["avatar"]
  state?: AvatarState
  still?: boolean
  size: number
  className?: string
}) {
  const visible = useDocumentVisible()
  const { shape, color, eyes } = avatar
  const config = useMemo(() => avatarConfig({ shape, color, eyes }, state), [shape, color, eyes, state])
  const workingKey = useWorkingKey(state === "working")

  return (
    <span aria-hidden className={cx("block shrink-0", className)} style={{ width: size, height: size }}>
      <AgentAvatar config={config} label="" paused={still || !visible} size={size} workingCycles={WORKING_CYCLES} workingKey={workingKey} />
    </span>
  )
}

export function avatarToIndicatorState(state: AvatarState): IndicatorState {
  if (isBotActiveAvatarState(state)) return "working"
  if (state === "waiting" || state === "blocked") return "waiting"
  if (state === "done") return "done"
  return "idle"
}

export function BotStatusAvatar({
  avatar,
  state = "idle",
  stillWhenIdle = false,
  size,
  className,
}: {
  avatar: BotSpec["avatar"]
  state?: AvatarState
  stillWhenIdle?: boolean
  size: number
  className?: string
}) {
  const active = isBotActiveAvatarState(state)
  const still = stillWhenIdle && state === "idle"

  return (
    <span
      className={cx("relative inline-flex shrink-0 items-center justify-center rounded-full", className)}
      data-bot-avatar-state={state}
    >
      {active ? (
        <span
          aria-hidden
          className="pointer-events-none absolute -inset-0.5 animate-pulse rounded-full ring-2 ring-amber-400/60 motion-reduce:animate-none"
          data-bot-working-ring=""
        />
      ) : null}
      <BotAvatar avatar={avatar} size={size} state={state} still={still} />
    </span>
  )
}
