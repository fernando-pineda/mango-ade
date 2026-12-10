import { useEffect, useState } from "react"

import type { PlaceId } from "@/lib/ipc"

import { botAttachment, type MediaSource } from "./ipc"

type Entry = { refs: number; url: Promise<string> }

const entries = new Map<string, Entry>()

function entryKey(place: PlaceId, bot: number, id: string): string {
  return `${place}:${String(bot)}:${id}`
}

function base64Bytes(data: string): Uint8Array<ArrayBuffer> {
  const binary = atob(data)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
  return bytes
}

export function base64ObjectUrl(mimeType: string, data: string): string {
  return URL.createObjectURL(new Blob([base64Bytes(data)], { type: mimeType }))
}

export function acquireAttachmentUrl(place: PlaceId, bot: number, id: string): Promise<string> {
  const key = entryKey(place, bot, id)
  const existing = entries.get(key)
  if (existing !== undefined) {
    existing.refs += 1
    return existing.url
  }
  const url = botAttachment(place, bot, id).then((attachment) => base64ObjectUrl(attachment.mimeType, attachment.dataBase64))
  entries.set(key, { refs: 1, url })
  url.catch(() => {
    if (entries.get(key)?.url === url) entries.delete(key)
  })
  return url
}

export function releaseAttachmentUrl(place: PlaceId, bot: number, id: string): void {
  const key = entryKey(place, bot, id)
  const entry = entries.get(key)
  if (entry === undefined) return
  entry.refs -= 1
  if (entry.refs > 0) return
  entries.delete(key)
  entry.url.then(
    (url) => {
      URL.revokeObjectURL(url)
    },
    () => {},
  )
}

export function heldAttachmentUrls(): number {
  return entries.size
}

export function webUrl(url: string): string | null {
  try {
    const parsed = new URL(url)
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.href : null
  } catch {
    return null
  }
}

export type MediaUrl = { url: string | null; failed: boolean }

export function useMediaUrl(place: PlaceId, bot: number, source: MediaSource | undefined): MediaUrl {
  const attachmentId = source?.type === "attachment" ? source.id : null
  const [loaded, setLoaded] = useState<{ id: string; url: string | null; failed: boolean } | null>(null)
  useEffect(() => {
    if (attachmentId === null) return
    let active = true
    acquireAttachmentUrl(place, bot, attachmentId).then(
      (url) => {
        if (active) setLoaded({ id: attachmentId, url, failed: false })
      },
      () => {
        if (active) setLoaded({ id: attachmentId, url: null, failed: true })
      },
    )
    return () => {
      active = false
      releaseAttachmentUrl(place, bot, attachmentId)
    }
  }, [place, bot, attachmentId])
  if (source === undefined) return { url: null, failed: false }
  if (source.type === "url") {
    const url = webUrl(source.url)
    return { url, failed: url === null }
  }
  if (loaded === null || loaded.id !== source.id) return { url: null, failed: false }
  return { url: loaded.url, failed: loaded.failed }
}
