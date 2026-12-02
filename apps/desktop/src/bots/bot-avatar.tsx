import { useEffect, useRef } from "react"
import { examples, getExample, type AvatarState } from "open-bot-avatar"
import { mountAvatar, type MountedAvatar } from "open-bot-avatar/dom"
import { fluffy } from "open-bot-avatar/materials/fluffy"

import { cn } from "@/lib/utils"
import { useDocumentVisible } from "@/lib/visibility"
import type { IndicatorState } from "@/sidebar/state-indicator"

import type { BotSpec } from "./ipc"

export const AVATAR_SHAPES = examples.map((example) => ({ id: example.id, name: example.name }))

export const AVATAR_COLORS = ["#ff6a1a", "#f5b700", "#3ddc97", "#38bdf8", "#a78bfa", "#f472b6", "#e5e5e5"]

function definition(shape: string) {
  const found = getExample(shape) ?? examples[0]
  if (found === undefined) throw new Error("open-bot-avatar ships no example shapes")
  return found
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
  const host = useRef<HTMLDivElement>(null)
  const mounted = useRef<MountedAvatar | null>(null)
  const visible = useDocumentVisible()
  const effectiveStill = still || !visible

  useEffect(
    () => () => {
      mounted.current?.destroy()
      mounted.current = null
    },
    [],
  )

  useEffect(() => {
    const options = {
      definition: definition(avatar.shape),
      color: avatar.color,
      material: fluffy,
      state,
      still: effectiveStill,
      label: "",
    }
    if (mounted.current !== null) {
      mounted.current.update(options)
    } else if (host.current !== null) {
      mounted.current = mountAvatar(host.current, options)
    }
  }, [avatar.shape, avatar.color, state, effectiveStill])

  return <div ref={host} aria-hidden className={cn("shrink-0", className)} style={{ width: size, height: size }} />
}

export function isBotActiveAvatarState(state: AvatarState): boolean {
  return state === "working" || state === "thinking"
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
      className={cn("relative inline-flex shrink-0 items-center justify-center rounded-full", className)}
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
