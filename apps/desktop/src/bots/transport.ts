import type { ChatTransport, UIMessageChunk } from "ai"

import type { PlaceId } from "@/lib/ipc"

import { chunkConverter, isLast, type BotUIMessage } from "./chunks"
import { sendToBot, subscribeToBot, type BotChunk, type BotImageInput } from "./ipc"

function extractBase64FromDataUrl(url: string): string {
  const marker = ";base64,"
  const index = url.indexOf(marker)
  return index >= 0 ? url.slice(index + marker.length) : url
}

function lastUserPayload(messages: readonly BotUIMessage[]): {
  text: string
  images: BotImageInput[]
} {
  const last = messages.at(-1)
  if (last?.role !== "user") throw new Error("there is no new message to send")
  const text = last.parts.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n")
  const images = last.parts.flatMap((part): BotImageInput[] => {
    if (part.type !== "file" || !part.mediaType.startsWith("image/")) return []
    return [
      {
        mimeType: part.mediaType,
        ...(part.filename !== undefined ? { name: part.filename } : {}),
        dataBase64: extractBase64FromDataUrl(part.url),
      },
    ]
  })
  return { text, images }
}

function createChunkStream(
  abortSignal: AbortSignal | undefined,
  initial: readonly BotChunk[],
  attach: (deliver: (chunk: BotChunk) => void, fail: (failure: Error) => void) => void,
): ReadableStream<UIMessageChunk> {
  const convert = chunkConverter()
  let reading = true
  let activeController: ReadableStreamDefaultController<UIMessageChunk> | null = null

  const detach = () => {
    if (!reading) return
    reading = false
    abortSignal?.removeEventListener("abort", detach)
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
          reading = false
          abortSignal?.removeEventListener("abort", detach)
          controller.close()
        }
      }

      const fail = (failure: Error) => {
        if (!reading) return
        reading = false
        abortSignal?.removeEventListener("abort", detach)
        controller.error(failure)
      }

      for (const chunk of initial) {
        deliver(chunk)
        if (!reading) return
      }

      attach(deliver, fail)
    },
    cancel() {
      reading = false
      abortSignal?.removeEventListener("abort", detach)
    },
  })
}

export function botTransport(place: PlaceId, bot: number): ChatTransport<BotUIMessage> {
  return {
    resumeStreamIsReplay: true,
    sendMessages: ({ messages, abortSignal }) => {
      const { text, images } = lastUserPayload(messages)
      return Promise.resolve(
        createChunkStream(abortSignal, [], (deliver, fail) => {
          sendToBot(place, bot, text, images, deliver).catch((failure: unknown) => {
            fail(failure instanceof Error ? failure : new Error(String(failure)))
          })
        }),
      )
    },
    reconnectToStream: async ({ abortSignal }) => {
      if (abortSignal?.aborted) return null
      const buffered: BotChunk[] = []
      let forward: ((chunk: BotChunk) => void) | null = null
      const active = await subscribeToBot(place, bot, (chunk) => {
        if (forward !== null) {
          forward(chunk)
        } else {
          buffered.push(chunk)
        }
      })
      if (!active || abortSignal?.aborted) return null
      return createChunkStream(abortSignal, buffered, (deliver) => {
        forward = deliver
      })
    },
  }
}
