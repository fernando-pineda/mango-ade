import { RiSendPlaneLine } from "@remixicon/react"
import { useEffect, useState } from "react"

import { BotAvatar } from "@/bots/bot-avatar"
import { listBots, queueBotMessage, type ListedBot } from "@/bots/ipc"
import { Button } from "@/components/base/buttons/button"
import { Modal, ModalBody, ModalFooter, ModalHeader } from "@/components/base/modal/modal"
import { Select, SelectItem } from "@/components/base/select/select"
import type { PlaceId } from "@/lib/ipc"
import { createStore } from "@/lib/store"

export const AGENT_SEND_GAP_MS = 3000
export const AGENT_SEND_DECLINED_MS = 60_000
const ARMING_MS = 600

export type AgentSendRequest = {
  place: PlaceId
  app: { slug: string; name: string }
  text: string
  botId: number | null
  settle: (error: Error | null) => void
}

export const agentSendStore = createStore<AgentSendRequest | null>(null)

let lastPrompt = Number.NEGATIVE_INFINITY
const declined = new Map<string, number>()

function appKey(place: PlaceId, slug: string): string {
  return `${place}/${slug}`
}

export function requestAgentSend(
  place: PlaceId,
  app: { slug: string; name: string },
  text: string,
  botId: number | null,
  now: () => number = Date.now,
): Promise<void> {
  if (agentSendStore.get() !== null) return Promise.reject(new Error("another message is waiting for the owner"))
  if (now() - lastPrompt < AGENT_SEND_GAP_MS) return Promise.reject(new Error("wait a few seconds before sending again"))
  if (now() - (declined.get(appKey(place, app.slug)) ?? Number.NEGATIVE_INFINITY) < AGENT_SEND_DECLINED_MS) {
    return Promise.reject(new Error("the owner declined; try again later"))
  }
  lastPrompt = now()
  return new Promise((resolve, reject) => {
    agentSendStore.set({
      place,
      app,
      text,
      botId,
      settle: (error) => {
        agentSendStore.set(null)
        lastPrompt = now()
        if (error === null) {
          resolve()
          return
        }
        declined.set(appKey(place, app.slug), lastPrompt)
        reject(error)
      },
    })
  })
}

export function cancelAgentSend(place: PlaceId, slug: string) {
  const request = agentSendStore.get()
  if (request?.place === place && request.app.slug === slug) request.settle(new Error("the app closed"))
}

export function agentMessage(app: { slug: string; name: string }, text: string): string {
  return `From the Mango app "${app.name}" (${app.slug}):\n${text}`
}

function AgentSendForm({ request }: { request: AgentSendRequest }) {
  const [bots, setBots] = useState<readonly ListedBot[] | null>(null)
  const [chosen, setChosen] = useState<number | null>(request.botId)
  const [armed, setArmed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    listBots(request.place).then(
      (listed) => {
        if (!alive) return
        setBots(listed)
        setChosen((current) => (listed.some((entry) => entry.bot.id === current) ? current : (listed[0]?.bot.id ?? null)))
      },
      (failure: unknown) => {
        if (alive) setError(String(failure))
      },
    )
    const timer = setTimeout(() => {
      setArmed(true)
    }, ARMING_MS)
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [request.place])

  const send = () => {
    if (chosen === null) return
    setBusy(true)
    queueBotMessage(request.place, chosen, { text: agentMessage(request.app, request.text), images: [], videos: [], files: [] }, false).then(
      () => {
        request.settle(null)
      },
      (failure: unknown) => {
        setBusy(false)
        setError(String(failure))
      },
    )
  }

  return (
    <>
      <ModalBody className="flex flex-col gap-3">
        <p className="text-body-2-regular text-text-secondary">
          <span className="text-text-primary">{request.app.name}</span> wants to send this message to an agent.
        </p>
        <p
          className="max-h-48 overflow-y-auto whitespace-pre-wrap break-words rounded-2lg bg-background-tertiary-default px-3 py-2 text-body-2-regular text-text-primary"
          data-agent-send-text=""
        >
          {request.text}
        </p>
        {bots !== null && bots.length === 0 ? (
          <p className="text-body-2-regular text-text-secondary">No persistent agent on this machine yet.</p>
        ) : (
          <Select
            isDisabled={bots === null}
            label="Agent"
            value={chosen === null ? null : String(chosen)}
            onChange={(next) => {
              setChosen(next === null ? null : Number(next))
            }}
          >
            {(bots ?? []).map((listed) => (
              <SelectItem key={listed.bot.id} id={String(listed.bot.id)} textValue={listed.bot.spec.name}>
                <span className="flex min-w-0 items-center gap-2">
                  <BotAvatar avatar={listed.bot.spec.avatar} size={18} still />
                  <span className="truncate">{listed.bot.spec.name}</span>
                </span>
              </SelectItem>
            ))}
          </Select>
        )}
      </ModalBody>
      {error === null ? null : (
        <p className="break-words px-4 pt-2 text-body-2-regular text-text-destructive" role="alert">
          {error}
        </p>
      )}
      <ModalFooter>
        <Button
          autoFocus
          variant="secondary"
          onClick={() => {
            request.settle(new Error("the owner declined"))
          }}
        >
          Cancel
        </Button>
        <Button
          data-agent-send-confirm=""
          disabled={!armed || busy || bots?.some((listed) => listed.bot.id === chosen) !== true}
          leadingIcon={RiSendPlaneLine}
          onClick={send}
        >
          Send
        </Button>
      </ModalFooter>
    </>
  )
}

export function AgentSendDialog() {
  const request = agentSendStore.use((current) => current)
  return (
    <Modal
      isOpen={request !== null}
      size="sm"
      onOpenChange={(open) => {
        if (!open) request?.settle(new Error("the owner declined"))
      }}
    >
      <ModalHeader title="Send to an agent" />
      {request === null ? null : <AgentSendForm key={`${request.place}-${request.app.slug}-${request.text}`} request={request} />}
    </Modal>
  )
}
