import { useEffect, useRef } from "react"
import { examples, getExample, type AvatarState } from "open-bot-avatar"
import { mountAvatar, type MountedAvatar } from "open-bot-avatar/dom"
import { fluffy } from "open-bot-avatar/materials/fluffy"

import { cn } from "@/lib/utils"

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

  useEffect(
    () => () => {
      mounted.current?.destroy()
      mounted.current = null
    },
    [],
  )

  useEffect(() => {
    const options = { definition: definition(avatar.shape), color: avatar.color, material: fluffy, state, still, label: "" }
    if (mounted.current !== null) {
      mounted.current.update(options)
    } else if (host.current !== null) {
      mounted.current = mountAvatar(host.current, options)
    }
  }, [avatar.shape, avatar.color, state, still])

  return <div ref={host} aria-hidden className={cn("shrink-0", className)} style={{ width: size, height: size }} />
}
