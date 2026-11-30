import { Channel, invoke } from "@tauri-apps/api/core"
import { listen, type UnlistenFn } from "@tauri-apps/api/event"
import * as v from "valibot"

const placeIdSchema = v.picklist(["host", "local"])

const sessionSchema = v.object({
  id: v.number(),
  parent: v.nullable(v.number()),
  name: v.string(),
  cwd: v.string(),
  state: v.nullable(v.picklist(["working", "waiting", "done"])),
  statusText: v.nullable(v.string()),
  lastActivityMs: v.number(),
})

const statusSchema = v.variant("kind", [
  v.object({ kind: v.literal("connecting") }),
  v.object({ kind: v.literal("connected"), daemonVersion: v.string() }),
  v.object({ kind: v.literal("unreachable"), reason: v.string() }),
  v.object({ kind: v.literal("lost"), reason: v.string() }),
  v.object({
    kind: v.literal("mismatch"),
    client: v.number(),
    daemon: v.number(),
    update: v.picklist(["app", "daemon"]),
  }),
  v.object({ kind: v.literal("unsupported") }),
  v.object({ kind: v.literal("invalid"), reason: v.string() }),
])

const placeSnapshotSchema = v.object({
  place: placeIdSchema,
  label: v.string(),
  status: statusSchema,
  sessions: v.array(sessionSchema),
})

const splitSchema = v.object({
  place: placeIdSchema,
  origin: v.number(),
  session: v.number(),
  edge: v.picklist(["right", "down"]),
})

export type PlaceId = v.InferOutput<typeof placeIdSchema>
export type Session = v.InferOutput<typeof sessionSchema>
export type PlaceSnapshot = v.InferOutput<typeof placeSnapshotSchema>
export type SplitRequest = v.InferOutput<typeof splitSchema>

export const FRAME_SNAPSHOT = 0
export const FRAME_OUTPUT = 1
export const FRAME_LOST = 2
export const FRAME_ENDED = 3

export async function loadPlaces(): Promise<PlaceSnapshot[]> {
  return v.parse(v.array(placeSnapshotSchema), await invoke("places"))
}

export function onPlace(handler: (snapshot: PlaceSnapshot) => void): Promise<UnlistenFn> {
  return listen("place", (event) => {
    handler(v.parse(placeSnapshotSchema, event.payload))
  })
}

export function onSplit(handler: (split: SplitRequest) => void): Promise<UnlistenFn> {
  return listen("split", (event) => {
    handler(v.parse(splitSchema, event.payload))
  })
}

type NewSession = {
  place: PlaceId
  parent: number | null
  name: string
  cwd: string | null
  command: string[]
}

export async function createSession(request: NewSession): Promise<Session> {
  return v.parse(sessionSchema, await invoke("create_session", request))
}

export async function closeSession(place: PlaceId, session: number): Promise<void> {
  await invoke("close_session", { place, session })
}

export async function homeDir(place: PlaceId): Promise<string> {
  return v.parse(v.string(), await invoke("home_dir", { place }))
}

const hostStatsSchema = v.object({
  cpuPercent: v.number(),
  cores: v.number(),
  ramPercent: v.number(),
  diskPercent: v.number(),
})

export type HostStats = v.InferOutput<typeof hostStatsSchema>

export async function hostStats(): Promise<HostStats> {
  return v.parse(hostStatsSchema, await invoke("host_stats"))
}

export async function listFolders(place: PlaceId, path: string): Promise<string[]> {
  return v.parse(v.array(v.string()), await invoke("list_folders", { place, path }))
}

export async function attach(
  place: PlaceId,
  session: number,
  size: { cols: number; rows: number },
  onFrame: (tag: number, bytes: Uint8Array) => void,
): Promise<number> {
  const output = new Channel<ArrayBuffer>((buffer) => {
    const frame = new Uint8Array(buffer)
    onFrame(frame[0] ?? FRAME_ENDED, frame.subarray(1))
  })
  return v.parse(v.number(), await invoke("attach", { place, session, cols: size.cols, rows: size.rows, output }))
}

export async function detach(attachment: number): Promise<void> {
  await invoke("detach", { attachment })
}

export async function resize(attachment: number, size: { cols: number; rows: number }): Promise<void> {
  await invoke("resize", { attachment, cols: size.cols, rows: size.rows })
}

export async function sendInput(place: PlaceId, session: number, bytes: Uint8Array): Promise<void> {
  await invoke("send_input", bytes, {
    headers: { "mango-place": place, "mango-session": String(session) },
  })
}
