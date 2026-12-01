import type { ChatTransport, UIMessageChunk } from "ai"

import type { PlaceId } from "@/lib/ipc"

import { chunkConverter, isLast, type BotUIMessage } from "./chunks"
import { sendToBot, stopBot } from "./ipc"

function lastUserText(messages: readonly BotUIMessage[]): string {
  const last = messages.at(-1)
  if (last?.role !== "user") throw new Error("there is no new message to send")
  return last.parts.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n")
}

export function botTransport(place: PlaceId, bot: number): ChatTransport<BotUIMessage> {
  return {
    sendMessages: ({ messages, abortSignal }) => {
      const text = lastUserText(messages)
      const convert = chunkConverter()
      let reading = true
      return Promise.resolve(
        new ReadableStream<UIMessageChunk>({
          start(controller) {
            abortSignal?.addEventListener("abort", () => {
              stopBot(place, bot).catch((failure: unknown) => {
                if (!reading) return
                reading = false
                controller.error(new Error(`Could not stop the bot: ${String(failure)}`))
              })
            })
            sendToBot(place, bot, text, (chunk) => {
              if (!reading) return
              for (const converted of convert(chunk)) controller.enqueue(converted)
              if (isLast(chunk)) {
                reading = false
                controller.close()
              }
            }).catch((failure: unknown) => {
              if (reading) controller.error(failure instanceof Error ? failure : new Error(String(failure)))
            })
          },
          cancel() {
            reading = false
          },
        }),
      )
    },
    reconnectToStream: () => Promise.resolve(null),
  }
}
