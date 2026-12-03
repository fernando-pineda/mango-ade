import type { ChatTransport, UIMessageChunk } from "ai"

import { isSupportedImageMime, isSupportedVideoMime } from "@/components/ai-elements/prompt-attachments"
import type { PlaceId } from "@/lib/ipc"

import { chunkConverter, isLast, parseBotAttachmentUrl, type BotUIMessage } from "./chunks"
import {
  readBotAttachment,
  sendToBot,
  subscribeToBot,
  type BotChunk,
  type BotFileInput,
  type BotImageInput,
  type BotVideoInput,
} from "./ipc"

function extractBase64FromDataUrl(url: string): string {
  const marker = ";base64,"
  const index = url.indexOf(marker)
  return index >= 0 ? url.slice(index + marker.length) : url
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ""
  const chunkSize = 0x8000
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize))
  }
  return btoa(binary)
}

async function attachmentDataBase64(url: string): Promise<string> {
  if (url.startsWith("data:")) return extractBase64FromDataUrl(url)
  const ref = parseBotAttachmentUrl(url)
  if (ref === null) throw new Error("the attachment reference is invalid")
  const buffer = await readBotAttachment(ref.place, ref.bot, ref.attachmentId)
  return bytesToBase64(new Uint8Array(buffer))
}

async function lastUserPayload(messages: readonly BotUIMessage[]): Promise<{
  text: string
  images: BotImageInput[]
  videos: BotVideoInput[]
  files: BotFileInput[]
}> {
  const last = messages.at(-1)
  if (last?.role !== "user") throw new Error("there is no new message to send")
  const text = last.parts.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n")
  const images: BotImageInput[] = []
  const videos: BotVideoInput[] = []
  const files: BotFileInput[] = []
  for (const part of last.parts) {
    if (part.type !== "file") continue
    const input = {
      mimeType: part.mediaType,
      ...(part.filename !== undefined ? { name: part.filename } : {}),
      dataBase64: await attachmentDataBase64(part.url),
    }
    if (isSupportedImageMime(part.mediaType)) images.push(input)
    else if (isSupportedVideoMime(part.mediaType)) videos.push(input)
    else files.push(input)
  }
  return { text, images, videos, files }
}

function createChunkStream(
  abortSignal: AbortSignal | undefined,
  initial: readonly BotChunk[],
  attach: (deliver: (chunk: BotChunk) => void, fail: (failure: Error) => void) => void,
  onDetach?: () => void,
): ReadableStream<UIMessageChunk> {
  const convert = chunkConverter()
  let reading = true
  let activeController: ReadableStreamDefaultController<UIMessageChunk> | null = null

  const release = () => {
    if (!reading) return false
    reading = false
    abortSignal?.removeEventListener("abort", detach)
    onDetach?.()
    return true
  }

  const detach = () => {
    if (!release()) return
    try {
      activeController?.close()
    } catch {
      activeController = null
    }
  }

  return new ReadableStream<UIMessageChunk>({
    start(controller) {
      activeController = controller
      if (abortSignal?.aborted) {
        detach()
        return
      }
      abortSignal?.addEventListener("abort", detach, { once: true })

      const deliver = (chunk: BotChunk) => {
        if (!reading) return
        for (const converted of convert(chunk)) controller.enqueue(converted)
        if (isLast(chunk)) {
          release()
          controller.close()
        }
      }

      const fail = (failure: Error) => {
        if (!release()) return
        controller.error(failure)
      }

      for (const chunk of initial) {
        deliver(chunk)
        if (!reading) return
      }

      attach(deliver, fail)
    },
    cancel() {
      release()
    },
  })
}

export function botTransport(place: PlaceId, bot: number): ChatTransport<BotUIMessage> {
  return {
    resumeStreamIsReplay: true,
    sendMessages: async ({ messages, abortSignal }) => {
      const { text, images, videos, files } = await lastUserPayload(messages)
      return Promise.resolve(
        createChunkStream(abortSignal, [], (deliver, fail) => {
          const request =
            videos.length > 0 || files.length > 0
              ? sendToBot(place, bot, text, images, deliver, videos, files)
              : sendToBot(place, bot, text, images, deliver)
          request.catch((failure: unknown) => {
            fail(failure instanceof Error ? failure : new Error(String(failure)))
          })
        }),
      )
    },
    reconnectToStream: async ({ abortSignal }) => {
      if (abortSignal?.aborted) return null
      const buffered: BotChunk[] = []
      let forward: ((chunk: BotChunk) => void) | null = null
      let detached = false
      const cleanup = () => {
        detached = true
        forward = null
        buffered.length = 0
      }
      const active = await subscribeToBot(place, bot, (chunk) => {
        if (detached) return
        if (forward !== null) {
          forward(chunk)
        } else {
          buffered.push(chunk)
        }
      })
      if (!active || abortSignal?.aborted) {
        cleanup()
        return null
      }
      return createChunkStream(
        abortSignal,
        buffered,
        (deliver) => {
          forward = deliver
        },
        cleanup,
      )
    },
  }
}
