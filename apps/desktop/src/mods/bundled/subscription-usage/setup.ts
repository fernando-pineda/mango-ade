import { runCommand, vaultEntries, type PlaceId } from "@/lib/ipc"
import { isConnected } from "@/lib/place-status"
import { createStore } from "@/lib/store"
import { placeRank, placesStore } from "@/state/places"

import { forgetReading } from "./footer"
import { KINDS, type Kind } from "./providers"

const PROGRAMS = [...new Set(Object.values(KINDS).flatMap((kind) => kind.standard?.programs ?? []))]

const DETECT_SCRIPT = 'for program in "$@"; do command -v "$program" >/dev/null 2>&1 && echo "$program"; done; exit 0'

export type Scan = { programs: ReadonlySet<string>; vault: ReadonlySet<string> } | { error: string }

export type Status =
  | { kind: "unchecked" }
  | { kind: "ready"; places: readonly [PlaceId, ...PlaceId[]] }
  | { kind: "vault"; entry: string; place: PlaceId }
  | { kind: "missing"; programs: readonly string[]; places: readonly PlaceId[] }

export type UsageCommand = { place: PlaceId; command: string }

export type UsageSettings = {
  hidden: readonly string[]
  commands: Readonly<Record<string, UsageCommand>>
  written: readonly { id: string; place: PlaceId; name?: string; command?: readonly string[] }[]
}

type SetupState = {
  scans: ReadonlyMap<PlaceId, Scan>
  checking: ReadonlySet<PlaceId>
  sources: ReadonlyMap<string, PlaceId>
  settings: UsageSettings
}

export const setupStore = createStore<SetupState>({
  scans: new Map(),
  checking: new Set(),
  sources: new Map(),
  settings: { hidden: [], commands: {}, written: [] },
})

function lastLine(text: string): string {
  return text.trim().split("\n").at(-1) ?? ""
}

export function scanOf(stdout: string, vault: readonly string[]): Scan {
  const lines = new Set(stdout.split("\n"))
  return { programs: new Set(PROGRAMS.filter((program) => lines.has(program))), vault: new Set(vault) }
}

async function scanPlace(place: PlaceId): Promise<Scan> {
  try {
    const [output, entries] = await Promise.all([runCommand(place, "sh", ["-c", DETECT_SCRIPT, "sh", ...PROGRAMS]), vaultEntries(place)])
    if (output.code !== 0) return { error: lastLine(output.stderr) || `exit code ${String(output.code)}` }
    return scanOf(output.stdout, entries.map((entry) => entry.name))
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) }
  }
}

let reloadMods: () => void = () => undefined

async function scan(places: readonly PlaceId[]) {
  if (places.length === 0) return
  const state = setupStore.get()
  setupStore.set({ ...state, checking: new Set([...state.checking, ...places]) })
  const results = await Promise.all(places.map(async (place) => [place, await scanPlace(place)] as const))
  const current = setupStore.get()
  setupStore.set({
    ...current,
    scans: new Map([...current.scans, ...results]),
    checking: new Set([...current.checking].filter((place) => !places.includes(place))),
  })
  reloadMods()
}

function connectedPlaces(): PlaceId[] {
  return placesStore
    .get()
    .places.filter(isConnected)
    .map((snapshot) => snapshot.place)
}

export function checkAgain(): Promise<void> {
  return scan(connectedPlaces())
}

let watching = false

export function watchPlaces(reload: () => void) {
  reloadMods = reload
  if (watching) return
  watching = true
  let connected = new Set<PlaceId>()
  const scanNewlyConnected = () => {
    const now = connectedPlaces()
    const fresh = now.filter((place) => !connected.has(place))
    connected = new Set(now)
    void scan(fresh)
  }
  placesStore.subscribe(scanNewlyConnected)
  scanNewlyConnected()
}

export function recordSource(id: string, place: PlaceId) {
  const state = setupStore.get()
  if (state.sources.get(id) === place) return
  setupStore.set({ ...state, sources: new Map(state.sources).set(id, place) })
}

function commandsById(settings: UsageSettings): Map<string, string> {
  return new Map([
    ...Object.entries(settings.commands).map(([id, command]) => [id, JSON.stringify(command)] as const),
    ...settings.written.map((entry) => [entry.id, JSON.stringify(entry)] as const),
  ])
}

export function recordSettings(settings: UsageSettings) {
  const before = commandsById(setupStore.get().settings)
  const after = commandsById(settings)
  for (const [id, command] of before) {
    if (after.get(id) !== command) forgetReading(id)
  }
  setupStore.set({ ...setupStore.get(), settings })
}

type Scanned = { place: PlaceId; programs: ReadonlySet<string>; vault: ReadonlySet<string> }

function scanned(scans: ReadonlyMap<PlaceId, Scan>): Scanned[] {
  const configured = placesStore.get().places.map((snapshot) => snapshot.place)
  const known = new Set(configured)
  const extra = [...scans.keys()].filter((place) => !known.has(place)).toSorted((a, b) => placeRank(a) - placeRank(b))
  return [...configured, ...extra].flatMap((place) => {
    const result = scans.get(place)
    return result === undefined || "error" in result ? [] : [{ place, ...result }]
  })
}

export function statusOf(standard: NonNullable<Kind["standard"]>, scans: ReadonlyMap<PlaceId, Scan>): Status {
  const places = scanned(scans)
  const [first] = places
  if (first === undefined) return { kind: "unchecked" }
  const installed = places.filter((place) => standard.programs.every((program) => place.programs.has(program)))
  const [best, ...others] = installed
    .filter((place) => standard.vault === undefined || place.vault.has(standard.vault))
    .map((place) => place.place)
  if (best !== undefined) return { kind: "ready", places: [best, ...others] }
  const [needsVault] = installed
  if (needsVault !== undefined && standard.vault !== undefined) return { kind: "vault", entry: standard.vault, place: needsVault.place }
  const nowhere = standard.programs.filter((program) => places.every((place) => !place.programs.has(program)))
  return {
    kind: "missing",
    programs: nowhere.length > 0 ? nowhere : standard.programs.filter((program) => !first.programs.has(program)),
    places: places.map((place) => place.place),
  }
}
