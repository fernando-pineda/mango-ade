import { setBotDraft } from "@/bots/drafts"
import { sendChat } from "@/bots/chat-store"
import { showBot } from "@/bots/store"
import { appsSectionStore, selectApp } from "@/apps/store"
import { openUrl, type PlaceId } from "@/lib/ipc"
import { viewStore } from "@/state/view"

import type { JsonObject } from "./schema"
import { selectedWidgetStore } from "./store"

const EXTERNAL = /^(https?:\/\/|tel:|mailto:)/i
const TOKEN_KEY = "mango.widgets.link-token"

export type MangoLink =
  | { kind: "bot"; place: PlaceId; bot: number; prompt: string | null; send: boolean; token: string | null }
  | { kind: "app"; place: PlaceId; slug: string }
  | { kind: "widget"; place: PlaceId; slug: string }
  | { kind: "open"; url: string }

export function linkToken(): string {
  const stored = localStorage.getItem(TOKEN_KEY)
  if (stored !== null) return stored
  const token = crypto.randomUUID()
  localStorage.setItem(TOKEN_KEY, token)
  return token
}

export function linkFor(action: JsonObject, place: PlaceId, createdByBot: number | null): string | null {
  const target = typeof action.place === "string" && action.place !== "" ? action.place : place
  switch (action.type) {
    case "open_url":
      return typeof action.url === "string" ? `mango://open?${new URLSearchParams({ url: action.url }).toString()}` : null
    case "open_app":
      return typeof action.slug === "string" ? `mango://app/${encodeURIComponent(target)}/${encodeURIComponent(action.slug)}` : null
    case "open_bot": {
      const bot = typeof action.bot_id === "number" ? action.bot_id : createdByBot
      if (bot === null) return null
      const query = new URLSearchParams()
      if (typeof action.prompt === "string") query.set("prompt", action.prompt)
      if (action.auto_send === true) query.set("send", "1")
      const encoded = query.toString()
      const suffix = encoded === "" ? "" : `?${encoded}`
      return `mango://bot/${encodeURIComponent(target)}/${String(bot)}${suffix}`
    }
    default:
      return null
  }
}

export function parseLink(raw: string): MangoLink | null {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return null
  }
  if (url.protocol !== "mango:") return null
  const parts = url.pathname.split("/").filter((part) => part !== "").map(decodeURIComponent)
  const [place, target] = parts
  switch (url.hostname) {
    case "open": {
      const external = url.searchParams.get("url") ?? ""
      return EXTERNAL.test(external) ? { kind: "open", url: external } : null
    }
    case "bot": {
      const bot = Number(target)
      if (place === undefined || !Number.isInteger(bot) || bot < 0) return null
      return {
        kind: "bot",
        place,
        bot,
        prompt: url.searchParams.get("prompt"),
        send: url.searchParams.get("send") === "1",
        token: url.searchParams.get("token"),
      }
    }
    case "app":
    case "widget":
      return place === undefined || target === undefined ? null : { kind: url.hostname, place, slug: target }
    default:
      return null
  }
}

export async function followLink(raw: string, trusted = false): Promise<void> {
  const link = parseLink(raw)
  if (link === null) return
  switch (link.kind) {
    case "open":
      await openUrl(link.url)
      return
    case "bot":
      showBot(link.place, link.bot)
      if (link.prompt === null) return
      if (link.send && (trusted || link.token === linkToken())) await sendChat(link.place, link.bot, { text: link.prompt, images: [], videos: [], files: [] })
      else setBotDraft(link.place, link.bot, link.prompt)
      return
    case "app":
      appsSectionStore.set("apps")
      selectApp(link.place, link.slug)
      viewStore.set("apps")
      return
    case "widget":
      appsSectionStore.set("widgets")
      selectedWidgetStore.set({ place: link.place, slug: link.slug })
      viewStore.set("apps")
      return
  }
}
