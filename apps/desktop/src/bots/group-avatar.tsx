import { RiGroupLine } from "@remixicon/react"

import { cx } from "@/utils/cx"

import { BotAvatar } from "./bot-avatar"
import type { Avatar } from "./ipc"

export function GroupAvatar({ avatars, size, className }: { avatars: readonly Avatar[]; size: number; className?: string }) {
  const shown = avatars.slice(0, 3)
  if (shown.length === 0) {
    return (
      <span aria-hidden className={cx("flex shrink-0 items-center justify-center text-foreground-icon-secondary", className)} style={{ width: size, height: size }}>
        <RiGroupLine size={Math.round(size * 0.8)} />
      </span>
    )
  }
  const face = Math.round(size * (shown.length === 1 ? 1 : 0.7))
  return (
    <span aria-hidden className={cx("relative flex shrink-0 items-center", className)} data-group-avatar={shown.length} style={{ width: size, height: size }}>
      {shown.map((avatar, index) => (
        <span
          key={index}
          className="absolute rounded-full ring-1 ring-background-secondary-default"
          style={{ left: shown.length === 1 ? 0 : (index * (size - face)) / (shown.length - 1), top: shown.length === 1 ? 0 : index % 2 === 0 ? 0 : size - face }}
        >
          <BotAvatar avatar={avatar} size={face} still />
        </span>
      ))}
    </span>
  )
}
