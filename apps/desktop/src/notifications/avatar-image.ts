import { avatarConfig } from "@/bots/avatar-model"
import type { BotSpec } from "@/bots/ipc"
import { renderAvatarPng } from "@/components/application/agent-avatar/agent-avatar"

const AVATAR_PNG_SIZE = 128
const DATA_URL_PREFIX = "data:image/png;base64,"

export function avatarPng(avatar: BotSpec["avatar"]): string | null {
  const url = renderAvatarPng({ ...avatarConfig(avatar, "done"), motion: 0, lookAt: "center" }, AVATAR_PNG_SIZE)
  return url?.startsWith(DATA_URL_PREFIX) ? url.slice(DATA_URL_PREFIX.length) : null
}
