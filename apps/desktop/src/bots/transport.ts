import type { ChatTransport, UIMessageChunk } from "ai"

import type { PlaceId } from "@/lib/ipc"

import { chunkConverter, isLast, type BotUIMessage } from "./chunks"
import { sendToBot, subscribeToBot, type BotChunk } from "./ipc"

function lastUserText(messages: readonly BotUIMessage[]): string {
  const last = messages.at(-1)
  if (last?.role !== "user") throw new Error("there is no new message to send")
  return last.parts.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n")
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
      const text = lastUserText(messages)
      return Promise.resolve(
        createChunkStream(abortSignal, [], (deliver, fail) => {
          sendToBot(place, bot, text, deliver).catch((failure: unknown) => {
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
