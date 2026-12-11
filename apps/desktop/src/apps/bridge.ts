import * as v from "valibot"

import type { BackendStatus } from "./ipc"
import type { FrameTheme } from "./theme-tokens"

export const BRIDGE_LIMITS = {
  inFlight: 32,
  keyBytes: 256,
  valueBytes: 256 * 1024,
  textChars: 4000,
  methodChars: 128,
  paramsBytes: 1024 * 1024,
} as const

export type BridgeHandlers = {
  get: (key: string) => Promise<string | null>
  set: (key: string, value: string | null) => Promise<void>
  list: () => Promise<string[]>
  send: (text: string, botId: number | null) => Promise<void>
  backendCall: (method: string, params: string) => Promise<string>
  backendStatus: () => Promise<BackendStatus | null>
}

export type FrameEvent = { source: unknown; origin: string; data: unknown }

type Target = { postMessage: (message: unknown, targetOrigin: string) => void }

const keySchema = v.pipe(
  v.string(),
  v.check((key) => key.length > 0 && new TextEncoder().encode(key).length <= BRIDGE_LIMITS.keyBytes, "invalid storage key"),
)

const callSchema = v.variant("method", [
  v.object({ method: v.literal("storage.get"), params: v.object({ key: keySchema }) }),
  v.object({
    method: v.literal("storage.set"),
    params: v.object({
      key: keySchema,
      value: v.pipe(
        v.string(),
        v.check((value) => new TextEncoder().encode(value).length <= BRIDGE_LIMITS.valueBytes, "stored value too large"),
      ),
    }),
  }),
  v.object({ method: v.literal("storage.delete"), params: v.object({ key: keySchema }) }),
  v.object({ method: v.literal("storage.list"), params: v.object({}) }),
  v.object({
    method: v.literal("agent.send"),
    params: v.object({
      text: v.pipe(v.string(), v.minLength(1), v.maxLength(BRIDGE_LIMITS.textChars)),
      botId: v.nullable(v.pipe(v.number(), v.integer())),
    }),
  }),
  v.object({
    method: v.literal("backend.call"),
    params: v.object({
      method: v.pipe(v.string(), v.minLength(1), v.maxLength(BRIDGE_LIMITS.methodChars)),
      params: v.pipe(
        v.string(),
        v.check((params) => new TextEncoder().encode(params).length <= BRIDGE_LIMITS.paramsBytes, "backend params too large"),
      ),
    }),
  }),
  v.object({ method: v.literal("backend.status"), params: v.object({}) }),
])

const envelopeSchema = v.variant("type", [
  v.object({ mango: v.literal(1), token: v.string(), type: v.literal("ready") }),
  v.object({
    mango: v.literal(1),
    token: v.string(),
    type: v.literal("call"),
    id: v.pipe(v.number(), v.integer(), v.minValue(1)),
    method: v.string(),
    params: v.unknown(),
  }),
])

export type FrameCall = v.InferOutput<typeof callSchema>

export type FrameMessage =
  | { type: "ready" }
  | { type: "call"; id: number; call: FrameCall }
  | { type: "invalid"; id: number; error: string }

export function readFrameMessage(event: FrameEvent, token: string, target: unknown): FrameMessage | null {
  if (target === null || event.source !== target || event.origin !== "null") return null
  const envelope = v.safeParse(envelopeSchema, event.data)
  if (!envelope.success || envelope.output.token !== token) return null
  if (envelope.output.type === "ready") return { type: "ready" }
  const { id, method, params } = envelope.output
  const call = v.safeParse(callSchema, { method, params })
  if (!call.success) return { type: "invalid", id, error: call.issues[0].message }
  return { type: "call", id, call: call.output }
}

export function createBridge({
  token,
  target,
  handlers,
}: {
  token: string
  target: () => Target | null
  handlers: BridgeHandlers
}) {
  let disposed = false
  let inFlight = 0
  const writes = new Map<string, { value: string | null; ids: number[] }>()
  const latest = new Map<string, string | null>()
  const flushing = new Set<string>()

  const post = (message: Record<string, unknown>) => {
    if (disposed) return
    target()?.postMessage({ mango: 1, token, ...message }, "*")
  }

  const reply = (id: number, outcome: { ok: true; value: unknown } | { ok: false; error: string }) => {
    inFlight -= 1
    post({ type: "result", id, ...outcome })
  }

  const settle = (id: number, work: Promise<unknown>) => {
    work.then(
      (value) => {
        reply(id, { ok: true, value: value ?? null })
      },
      (failure: unknown) => {
        reply(id, { ok: false, error: failure instanceof Error ? failure.message : String(failure) })
      },
    )
  }

  const flush = async (key: string) => {
    flushing.add(key)
    try {
      for (let batch = writes.get(key); batch !== undefined; batch = writes.get(key)) {
        writes.delete(key)
        try {
          await handlers.set(key, batch.value)
          for (const id of batch.ids) reply(id, { ok: true, value: null })
        } catch (failure) {
          const error = failure instanceof Error ? failure.message : String(failure)
          for (const id of batch.ids) reply(id, { ok: false, error })
        }
      }
    } finally {
      flushing.delete(key)
      latest.delete(key)
    }
  }

  const write = (id: number, key: string, value: string | null) => {
    latest.set(key, value)
    const queued = writes.get(key)
    if (queued === undefined) writes.set(key, { value, ids: [id] })
    else {
      queued.value = value
      queued.ids.push(id)
    }
    if (!flushing.has(key)) void flush(key)
  }

  const dispatch = (id: number, call: FrameCall) => {
    switch (call.method) {
      case "storage.get": {
        const key = call.params.key
        settle(id, latest.has(key) ? Promise.resolve(latest.get(key) ?? null) : handlers.get(key))
        return
      }
      case "storage.set":
        write(id, call.params.key, call.params.value)
        return
      case "storage.delete":
        write(id, call.params.key, null)
        return
      case "storage.list":
        settle(id, handlers.list())
        return
      case "agent.send":
        settle(id, handlers.send(call.params.text, call.params.botId))
        return
      case "backend.call":
        settle(id, handlers.backendCall(call.params.method, call.params.params))
        return
      case "backend.status":
        settle(id, handlers.backendStatus())
        return
    }
  }

  return {
    handle(event: FrameEvent): FrameMessage["type"] | null {
      if (disposed) return null
      const message = readFrameMessage(event, token, target())
      if (message === null) return null
      if (message.type === "ready") return "ready"
      inFlight += 1
      if (message.type === "invalid") reply(message.id, { ok: false, error: message.error })
      else if (inFlight > BRIDGE_LIMITS.inFlight) reply(message.id, { ok: false, error: "too many pending requests" })
      else dispatch(message.id, message.call)
      return message.type
    },
    sendTheme(theme: FrameTheme) {
      post({ type: "theme", theme: theme.dark ? "dark" : "light", tokens: theme.tokens })
    },
    sendBackendEvent(event: string, data: string) {
      post({ type: "backend-event", event, data })
    },
    sendBackendStatus(status: BackendStatus) {
      post({ type: "backend-status", status })
    },
    dispose() {
      disposed = true
    },
  }
}

export type Bridge = ReturnType<typeof createBridge>
