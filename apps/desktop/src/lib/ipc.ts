import { Channel, invoke } from "@tauri-apps/api/core"
import { listen, type UnlistenFn } from "@tauri-apps/api/event"
import * as v from "valibot"

export const LOCAL_PLACE_ID = "local"
export const DEFAULT_HOST_PLACE_ID = "host"
export const PLACE_ID_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/
export const placeIdSchema = v.pipe(v.string(), v.regex(PLACE_ID_PATTERN))

export type PlaceId = string

export function isLocalPlace(place: PlaceId): boolean {
  return place === LOCAL_PLACE_ID
}

export const remoteHostSchema = v.object({
  id: placeIdSchema,
  address: v.string(),
  name: v.nullable(v.string()),
})

export type RemoteHost = v.InferOutput<typeof remoteHostSchema>

const stateSchema = v.picklist(["working", "waiting", "done"])

export const sessionSchema = v.object({
  id: v.number(),
  parent: v.nullable(v.number()),
  name: v.string(),
  cwd: v.string(),
  state: v.nullable(stateSchema),
  statusText: v.nullable(v.string()),
  lastActivityMs: v.number(),
  program: v.nullable(v.string()),
  running: v.boolean(),
  mobileViewing: v.boolean(),
  ownerBot: v.nullable(v.number()),
})

const statusSchema = v.variant("kind", [
  v.object({ kind: v.literal("connecting") }),
  v.object({ kind: v.literal("connected"), daemonVersion: v.string(), display: v.boolean() }),
  v.object({ kind: v.literal("updating"), targetVersion: v.nullable(v.string()) }),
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

export const protocolWarningSchema = v.object({
  family: v.string(),
  client: v.number(),
  daemon: v.number(),
  update: v.picklist(["app", "daemon"]),
  message: v.string(),
})

const placeSnapshotSchema = v.object({
  place: placeIdSchema,
  label: v.string(),
  status: statusSchema,
  sessions: v.array(sessionSchema),
  protocolWarning: v.optional(v.nullable(protocolWarningSchema)),
})

const splitSchema = v.object({
  place: placeIdSchema,
  origin: v.number(),
  session: v.number(),
  edge: v.picklist(["right", "down"]),
})

const browserOpenedSchema = v.object({
  place: placeIdSchema,
  session: v.number(),
})

export type Session = v.InferOutput<typeof sessionSchema>
export type ProtocolWarning = v.InferOutput<typeof protocolWarningSchema>
export type PlaceSnapshot = v.InferOutput<typeof placeSnapshotSchema>
export type SplitRequest = v.InferOutput<typeof splitSchema>
export type BrowserOpenedEvent = v.InferOutput<typeof browserOpenedSchema>

export const FRAME_SNAPSHOT = 0
export const FRAME_OUTPUT = 1
export const FRAME_LOST = 2
export const FRAME_ENDED = 3
export const FRAME_TAKEN_OVER = 4

export async function loadPlaces(): Promise<PlaceSnapshot[]> {
  return v.parse(v.array(placeSnapshotSchema), await invoke("places"))
}

export function onPlace(handler: (snapshot: PlaceSnapshot) => void): Promise<UnlistenFn> {
  return listen("place", (event) => {
    handler(v.parse(placeSnapshotSchema, event.payload))
  })
}

export function onPlaceRemoved(handler: (place: PlaceId) => void): Promise<UnlistenFn> {
  return listen("place-removed", (event) => {
    handler(v.parse(placeIdSchema, event.payload))
  })
}

export function onSplit(handler: (split: SplitRequest) => void): Promise<UnlistenFn> {
  return listen("split", (event) => {
    handler(v.parse(splitSchema, event.payload))
  })
}

export function onBrowserOpened(handler: (opened: BrowserOpenedEvent) => void): Promise<UnlistenFn> {
  return listen("browser-opened", (event) => {
    handler(v.parse(browserOpenedSchema, event.payload))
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

export async function createBotWorker(request: {
  place: PlaceId
  bot: number
  name: string
  cwd: string | null
  command: string[]
}): Promise<Session> {
  return v.parse(sessionSchema, await invoke("create_bot_worker", request))
}

export async function closeSession(place: PlaceId, session: number): Promise<void> {
  await invoke("close_session", { place, session })
}

export async function renameSession(place: PlaceId, session: number, name: string): Promise<void> {
  await invoke("rename_session", { place, session, name })
}

const providerAuthStatusSchema = v.picklist(["signed_in", "signed_out", "unknown", "not_installed"])

const providerTransportSchema = v.picklist(["acp", "direct"])

const agentProviderSchema = v.object({
  id: v.string(),
  label: v.string(),
  program: v.string(),
  binaryPath: v.nullable(v.string()),
  installed: v.boolean(),
  authStatus: providerAuthStatusSchema,
  defaultCommand: v.array(v.string()),
  loginHint: v.nullable(v.string()),
  installHint: v.nullable(v.string()),
  transports: v.array(providerTransportSchema),
})

export type ProviderAuthStatus = v.InferOutput<typeof providerAuthStatusSchema>
export type ProviderTransport = v.InferOutput<typeof providerTransportSchema>
export type AgentProvider = v.InferOutput<typeof agentProviderSchema>

export async function agentProviders(place: PlaceId): Promise<AgentProvider[]> {
  return v.parse(v.array(agentProviderSchema), await invoke("agent_providers", { place }))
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

export async function hostStats(place: PlaceId): Promise<HostStats> {
  return v.parse(hostStatsSchema, await invoke("host_stats", { place }))
}

export async function listFolders(place: PlaceId, path: string): Promise<string[]> {
  return v.parse(v.array(v.string()), await invoke("list_folders", { place, path }))
}

export async function attach(
  place: PlaceId,
  session: number,
  size: { cols: number; rows: number },
  onFrame: (tag: number, bytes: Uint8Array) => void,
  options?: { mobile?: boolean },
): Promise<number> {
  const output = new Channel<ArrayBuffer>((buffer) => {
    const frame = new Uint8Array(buffer)
    onFrame(frame[0] ?? FRAME_ENDED, frame.subarray(1))
  })
  return v.parse(
    v.number(),
    await invoke("attach", {
      place,
      session,
      cols: size.cols,
      rows: size.rows,
      mobile: options?.mobile ?? false,
      output,
    }),
  )
}

export async function detach(attachment: number): Promise<void> {
  await invoke("detach", { attachment })
}

export async function resize(attachment: number, size: { cols: number; rows: number }): Promise<void> {
  await invoke("resize", { attachment, cols: size.cols, rows: size.rows })
}

export async function takeoverSession(
  place: PlaceId,
  session: number,
  size: { cols: number; rows: number },
): Promise<void> {
  await invoke("takeover_session", { place, session, cols: size.cols, rows: size.rows })
}

export async function sendInput(place: PlaceId, session: number, bytes: Uint8Array): Promise<void> {
  await invoke("send_input", bytes, {
    headers: { "mango-place": place, "mango-session": String(session) },
  })
}

export const DISPLAY_KEY = 0
export const DISPLAY_DELTA = 1
export const DISPLAY_LOST = 2
export const DISPLAY_ENDED = 3
export const DISPLAY_FAILED = 4
export const DISPLAY_LIVE = 5
export const DISPLAY_PAGE = 6

export type DisplayTarget =
  | { kind: "session"; place: PlaceId; session: number; tab?: number }
  | { kind: "bot"; place: PlaceId; bot: number }

export type DisplayPage = { title: string; url: string | null }

export function parseDisplayPage(bytes: Uint8Array): DisplayPage | null {
  if (bytes.byteLength < 5) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const titleLen = view.getUint32(0, false)
  const urlFlagAt = 4 + titleLen
  if (urlFlagAt >= bytes.byteLength) return null
  const decoder = new TextDecoder()
  const title = decoder.decode(bytes.subarray(4, urlFlagAt))
  const url = bytes[urlFlagAt] === 1 ? decoder.decode(bytes.subarray(urlFlagAt + 1)) : null
  return { title, url }
}

export type OwnerInput =
  | { PointerMove: { x: number; y: number } }
  | { Button: { button: "Left" | "Middle" | "Right"; pressed: boolean } }
  | { Scroll: "Up" | "Down" | "Left" | "Right" }
  | { Key: { keysym: number; pressed: boolean } }
  | { Text: string }

export type DisplaySize = { width: number; height: number }

export async function watchDisplay(
  target: DisplayTarget,
  browser: boolean,
  size: DisplaySize | null,
  onFrame: (tag: number, bytes: Uint8Array) => void,
): Promise<number> {
  const output = new Channel<ArrayBuffer>((buffer) => {
    const frame = new Uint8Array(buffer)
    onFrame(frame[0] ?? DISPLAY_ENDED, frame.subarray(1))
  })
  return v.parse(v.number(), await invoke("display_watch", { target, browser, size, output }))
}

export async function unwatchDisplay(viewer: number): Promise<void> {
  await invoke("display_unwatch", { viewer })
}

export async function resizeDisplay(viewer: number, size: DisplaySize): Promise<void> {
  await invoke("display_resize", { viewer, size })
}

const controlOutcomeSchema = v.picklist(["controlled", "released", "held"])

type ControlOutcome = v.InferOutput<typeof controlOutcomeSchema>

export async function controlDisplay(viewer: number, take: boolean): Promise<ControlOutcome> {
  return v.parse(controlOutcomeSchema, await invoke("display_control", { viewer, take }))
}

const inputOutcomeSchema = v.picklist(["delivered", "released"])
const pasteOutcomeSchema = v.picklist(["delivered", "released", "empty"])

export async function sendDisplayInput(viewer: number, input: OwnerInput): Promise<v.InferOutput<typeof inputOutcomeSchema>> {
  return v.parse(inputOutcomeSchema, await invoke("display_input", { viewer, input }))
}

export async function pasteDisplay(viewer: number): Promise<v.InferOutput<typeof pasteOutcomeSchema>> {
  return v.parse(pasteOutcomeSchema, await invoke("display_paste", { viewer }))
}

export async function isDisplayPageOnly(viewer: number): Promise<boolean> {
  return v.parse(v.boolean(), await invoke("display_is_page_only", { viewer }))
}

export async function openDisplayUrl(viewer: number, url: string): Promise<void> {
  await invoke("display_open_url", { viewer, url })
}

export async function closeDisplayTab(target: DisplayTarget): Promise<void> {
  await invoke("display_close_tab", { target })
}

const fileEntrySchema = v.object({
  name: v.string(),
  kind: v.picklist(["file", "directory", "symlink", "special"]),
  size: v.number(),
  modifiedMs: v.number(),
  readable: v.boolean(),
})

const filePreviewSchema = v.variant("kind", [
  v.object({ kind: v.literal("text"), text: v.string(), size: v.number(), truncated: v.boolean() }),
  v.object({ kind: v.literal("image"), size: v.number() }),
  v.object({ kind: v.literal("video"), size: v.number() }),
  v.object({ kind: v.literal("other"), size: v.number() }),
])

const transferSchema = v.object({
  id: v.number(),
  place: placeIdSchema,
  direction: v.picklist(["upload", "download"]),
  name: v.string(),
  local: v.string(),
  remote: v.string(),
  transferred: v.number(),
  size: v.number(),
  state: v.variant("kind", [
    v.object({ kind: v.literal("queued") }),
    v.object({ kind: v.literal("running") }),
    v.object({ kind: v.literal("interrupted"), reason: v.string() }),
    v.object({ kind: v.literal("done") }),
    v.object({ kind: v.literal("failed"), reason: v.string() }),
  ]),
})

export type FileEntry = v.InferOutput<typeof fileEntrySchema>
export type FilePreview = v.InferOutput<typeof filePreviewSchema>
export type Transfer = v.InferOutput<typeof transferSchema>

export async function listEntries(place: PlaceId, path: string): Promise<FileEntry[]> {
  return v.parse(v.array(fileEntrySchema), await invoke("list_entries", { place, path }))
}

export async function previewFile(place: PlaceId, path: string): Promise<FilePreview> {
  return v.parse(filePreviewSchema, await invoke("preview_file", { place, path }))
}

export async function readImage(place: PlaceId, path: string): Promise<ArrayBuffer> {
  return v.parse(v.instance(ArrayBuffer), await invoke("read_image", { place, path }))
}

export async function sendPath(place: PlaceId, session: number, path: string): Promise<void> {
  await invoke("send_path", { place, session, path })
}

const pasteProgressSchema = v.object({ name: v.string(), sent: v.number(), total: v.number() })

export type PasteProgress = v.InferOutput<typeof pasteProgressSchema>
export type EntryKind = FileEntry["kind"]

function progressChannel(onProgress: (progress: PasteProgress) => void): Channel {
  return new Channel((message) => {
    onProgress(v.parse(pasteProgressSchema, message))
  })
}

export async function readClipboardText(): Promise<string | null> {
  return v.parse(v.nullable(v.string()), await invoke("clipboard_read_text"))
}

export async function writeClipboardText(text: string): Promise<void> {
  await invoke("clipboard_write_text", { text })
}

export async function pasteClipboard(
  place: PlaceId,
  session: number,
  onProgress: (progress: PasteProgress) => void,
): Promise<string> {
  const progress = progressChannel(onProgress)
  return v.parse(v.string(), await invoke("paste_clipboard", { place, session, progress }))
}

export async function pasteFiles(
  place: PlaceId,
  session: number,
  paths: string[],
  onProgress: (progress: PasteProgress) => void,
): Promise<string> {
  const progress = progressChannel(onProgress)
  return v.parse(v.string(), await invoke("paste_files", { place, session, paths, progress }))
}

export async function pathKinds(place: PlaceId, paths: string[]): Promise<(EntryKind | null)[]> {
  return v.parse(v.array(v.nullable(fileEntrySchema.entries.kind)), await invoke("path_kinds", { place, paths }))
}

export async function openUrl(url: string): Promise<void> {
  await invoke("open_url", { url })
}

export async function startUploads(place: PlaceId, paths: string[], dir: string): Promise<void> {
  await invoke("start_uploads", { place, paths, dir })
}

export async function startDownload(place: PlaceId, path: string): Promise<void> {
  await invoke("start_download", { place, path })
}

export async function loadTransfers(): Promise<Transfer[]> {
  return v.parse(v.array(transferSchema), await invoke("transfers"))
}

export async function removeTransfer(id: number): Promise<void> {
  await invoke("remove_transfer", { id })
}

export function onTransfer(handler: (transfer: Transfer) => void): Promise<UnlistenFn> {
  return listen("transfer", (event) => {
    handler(v.parse(transferSchema, event.payload))
  })
}

const vaultEntrySchema = v.object({
  name: v.string(),
  user: v.string(),
  note: v.string(),
})

const copyOutcomeSchema = v.picklist(["copied", "exists"])

export type VaultEntry = v.InferOutput<typeof vaultEntrySchema>
type CopyOutcome = v.InferOutput<typeof copyOutcomeSchema>

type VaultEntryInput = VaultEntry & { password: string }
type VaultEntryChange = VaultEntry & { password: string | null }

export async function vaultEntries(place: PlaceId): Promise<VaultEntry[]> {
  return v.parse(v.array(vaultEntrySchema), await invoke("vault_entries", { place }))
}

export async function revealPassword(place: PlaceId, name: string): Promise<string> {
  return v.parse(v.string(), await invoke("vault_reveal", { place, name }))
}

export async function copyPassword(place: PlaceId, name: string): Promise<void> {
  await invoke("vault_copy_password", { place, name })
}

export async function addVaultEntry(place: PlaceId, entry: VaultEntryInput): Promise<void> {
  await invoke("vault_add", { place, entry })
}

export async function updateVaultEntry(place: PlaceId, name: string, change: VaultEntryChange): Promise<void> {
  await invoke("vault_update", { place, name, change })
}

export async function deleteVaultEntry(place: PlaceId, name: string): Promise<void> {
  await invoke("vault_delete", { place, name })
}

export async function copyVaultEntry(
  place: PlaceId,
  target: PlaceId,
  name: string,
  replace: boolean,
): Promise<CopyOutcome> {
  return v.parse(copyOutcomeSchema, await invoke("vault_copy", { place, target, name, replace }))
}

const timelineEntrySchema = v.variant("kind", [
  v.object({ kind: v.literal("message"), atMs: v.number(), from: v.nullable(v.number()), to: v.number(), text: v.string() }),
  v.object({ kind: v.literal("status"), atMs: v.number(), state: stateSchema, text: v.nullable(v.string()) }),
  v.object({ kind: v.literal("computer"), atMs: v.number(), action: v.string() }),
  v.object({ kind: v.literal("secret"), atMs: v.number(), name: v.string() }),
])

export type TimelineEntry = v.InferOutput<typeof timelineEntrySchema>

export async function sessionTimeline(place: PlaceId, session: number): Promise<TimelineEntry[]> {
  return v.parse(v.array(timelineEntrySchema), await invoke("session_timeline", { place, session }))
}

export type ZoomChange = "in" | "out" | "reset"

export async function zoomApp(change: ZoomChange): Promise<number> {
  return v.parse(v.number(), await invoke("zoom", { change }))
}

export async function zoomLevel(): Promise<number> {
  return v.parse(v.number(), await invoke("zoom_level"))
}

const hostDetailsSchema = v.object({
  hostname: v.string(),
  os: v.string(),
  uptimeSecs: v.number(),
  cores: v.number(),
  load: v.tuple([v.number(), v.number(), v.number()]),
  ramUsed: v.number(),
  ramTotal: v.number(),
  diskUsed: v.number(),
  diskTotal: v.number(),
})

export type HostDetails = v.InferOutput<typeof hostDetailsSchema>

export async function hostDetails(place: PlaceId): Promise<HostDetails> {
  return v.parse(hostDetailsSchema, await invoke("host_details", { place }))
}

const skillCopySchema = v.object({
  folder: v.string(),
  path: v.string(),
  state: v.picklist(["missing", "current", "different"]),
})

export type SkillCopy = v.InferOutput<typeof skillCopySchema>

export async function skillStatus(place: PlaceId): Promise<SkillCopy[]> {
  return v.parse(v.array(skillCopySchema), await invoke("skill_status", { place }))
}

export async function installSkill(place: PlaceId, folder: string): Promise<SkillCopy[]> {
  return v.parse(v.array(skillCopySchema), await invoke("install_skill", { place, folder }))
}

const settingsSchema = v.object({
  host: v.nullable(v.object({ address: v.string(), name: v.nullable(v.string()) })),
  hosts: v.array(remoteHostSchema),
  hostError: v.nullable(v.string()),
  localRemoteAccess: v.boolean(),
  skillFolders: v.array(v.string()),
  appVersion: v.string(),
  protocolVersion: v.number(),
})

export type Settings = v.InferOutput<typeof settingsSchema>

const notificationPermissionSchema = v.picklist(["granted", "denied", "default"])

export type NativeNotificationPermission = v.InferOutput<typeof notificationPermissionSchema>

export async function notificationPermissionStatus(): Promise<NativeNotificationPermission> {
  return v.parse(notificationPermissionSchema, await invoke("notification_permission_status"))
}

export async function requestNativeNotificationPermission(): Promise<NativeNotificationPermission> {
  return v.parse(notificationPermissionSchema, await invoke("request_notification_permission"))
}

export const pushEnvironmentSchema = v.picklist(["sandbox", "production"])

export type PushEnvironment = v.InferOutput<typeof pushEnvironmentSchema>

const pushStatusSchema = v.object({
  supported: v.boolean(),
  configured: v.boolean(),
  deviceCount: v.number(),
})

export type PushStatus = v.InferOutput<typeof pushStatusSchema>

export async function registerPushDevice(
  place: PlaceId,
  token: string,
  environment: PushEnvironment,
  deviceName: string | null,
): Promise<boolean> {
  return v.parse(v.boolean(), await invoke("register_push_device", { place, token, environment, deviceName }))
}

export async function unregisterPushDevice(place: PlaceId, token: string): Promise<boolean> {
  return v.parse(v.boolean(), await invoke("unregister_push_device", { place, token }))
}

export async function pushStatus(place: PlaceId): Promise<PushStatus> {
  return v.parse(pushStatusSchema, await invoke("push_status", { place }))
}

export async function loadSettings(): Promise<Settings> {
  return v.parse(settingsSchema, await invoke("settings"))
}

export async function saveHost(address: string, name: string): Promise<boolean> {
  return v.parse(v.boolean(), await invoke("save_host", { address, name }))
}

export async function addRemoteHost(address: string, name: string, id?: string): Promise<PlaceId> {
  return v.parse(placeIdSchema, await invoke("add_remote_host", { address, name, id: id ?? null }))
}

export async function updateRemoteHost(id: PlaceId, address: string, name: string): Promise<boolean> {
  return v.parse(v.boolean(), await invoke("update_remote_host", { id, address, name }))
}

export async function removeRemoteHost(id: PlaceId): Promise<void> {
  await invoke("remove_remote_host", { id })
}

export async function setLocalRemoteAccess(enabled: boolean): Promise<boolean> {
  return v.parse(v.boolean(), await invoke("set_local_remote_access", { enabled }))
}

export async function localTailscaleAddress(): Promise<string | null> {
  return v.parse(v.nullable(v.string()), await invoke("local_tailscale_address"))
}

export async function saveSkillFolders(folders: string[]): Promise<string[]> {
  return v.parse(v.array(v.string()), await invoke("save_skill_folders", { folders }))
}

export async function saveUsageShown(id: string, shown: boolean): Promise<void> {
  await invoke("save_usage_shown", { id, shown })
}

export async function saveUsageCommand(name: string, command: { place: PlaceId; command: string } | null): Promise<void> {
  await invoke("save_usage_command", { name, command })
}

const runOutputSchema = v.object({ code: v.nullable(v.number()), stdout: v.string(), stderr: v.string() })

export type RunOutput = v.InferOutput<typeof runOutputSchema>

export async function runCommand(place: PlaceId, program: string, args: readonly string[]): Promise<RunOutput> {
  return v.parse(runOutputSchema, await invoke("run_command", { place, program, args }))
}

type ConfigValue = string | number | boolean | ConfigValue[] | ConfigTable
export type ConfigTable = { [key: string]: ConfigValue }

const configValueSchema: v.GenericSchema<ConfigValue> = v.lazy(() =>
  v.union([v.string(), v.number(), v.boolean(), v.array(configValueSchema), v.record(v.string(), configValueSchema)]),
)

const modsSchema = v.object({
  folder: v.string(),
  entries: v.array(v.object({ name: v.string(), error: v.nullable(v.string()) })),
  configs: v.record(v.string(), configValueSchema),
  configError: v.nullable(v.string()),
})

export type ModsListing = v.InferOutput<typeof modsSchema>

export async function loadModsListing(): Promise<ModsListing> {
  return v.parse(modsSchema, await invoke("mods"))
}

export function onModsChanged(handler: () => void): Promise<UnlistenFn> {
  return listen("mods", handler)
}

const RELEASES_URL = "https://api.github.com/repos/fernando-pineda/mango-ade/releases/latest"

const releaseSchema = v.object({ tag_name: v.string() })

const daemonStartupIssueSchema = v.variant("kind", [
  v.object({
    kind: v.literal("appTranslocated"),
    path: v.string(),
    logPath: v.nullable(v.string()),
  }),
  v.object({
    kind: v.literal("startFailed"),
    message: v.string(),
    logPath: v.nullable(v.string()),
  }),
])

export type DaemonStartupIssue = v.InferOutput<typeof daemonStartupIssueSchema>

export async function loadLocalDaemonIssue(): Promise<DaemonStartupIssue | null> {
  return v.parse(v.nullable(daemonStartupIssueSchema), await invoke("local_daemon_issue"))
}

export function onLocalDaemonIssue(
  handler: (issue: DaemonStartupIssue | null) => void,
): Promise<UnlistenFn> {
  return listen("local-daemon-issue", (event) => {
    handler(v.parse(v.nullable(daemonStartupIssueSchema), event.payload))
  })
}

export async function setAppForeground(active: boolean): Promise<void> {
  await invoke("set_app_foreground", { active })
}

export async function reconnectPlace(place: PlaceId): Promise<void> {
  await invoke("reconnect_place", { place })
}

export async function latestRelease(): Promise<string | null> {
  const response = await fetch(RELEASES_URL, { headers: { Accept: "application/vnd.github+json" } })
  if (response.status === 404) return null
  if (!response.ok) throw new Error(`GitHub answered ${String(response.status)}`)
  return v.parse(releaseSchema, await response.json()).tag_name
}

const appUpdatePhaseSchema = v.picklist(["downloading", "verifying", "installing", "relaunching", "error"])

const appUpdateProgressSchema = v.object({
  phase: appUpdatePhaseSchema,
  tag: v.string(),
  progressPercent: v.optional(v.nullable(v.number())),
  downloadedBytes: v.optional(v.nullable(v.number())),
  totalBytes: v.optional(v.nullable(v.number())),
  message: v.optional(v.nullable(v.string())),
})

export type AppUpdateProgress = v.InferOutput<typeof appUpdateProgressSchema>

export async function installAppUpdate(tag: string): Promise<void> {
  await invoke("install_app_update", { tag })
}

export function onAppUpdateProgress(handler: (progress: AppUpdateProgress) => void): Promise<UnlistenFn> {
  return listen("app-update-progress", (event) => {
    handler(v.parse(appUpdateProgressSchema, event.payload))
  })
}

const daemonUpdateResultSchema = v.variant("kind", [
  v.object({ kind: v.literal("updated"), fromVersion: v.string(), toVersion: v.string() }),
  v.object({ kind: v.literal("alreadyCurrent"), version: v.string() }),
  v.object({ kind: v.literal("unsupported") }),
])

export type DaemonUpdateResult = v.InferOutput<typeof daemonUpdateResultSchema>

export async function updateDaemon(place: PlaceId, tag: string): Promise<DaemonUpdateResult> {
  return v.parse(daemonUpdateResultSchema, await invoke("update_daemon", { place, tag }))
}
