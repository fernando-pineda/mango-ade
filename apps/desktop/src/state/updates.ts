import * as v from "valibot"

import { latestRelease, loadSettings } from "@/lib/ipc"
import { report } from "@/lib/report"
import { createStore } from "@/lib/store"
import { loadStored } from "@/lib/stored"

const DISMISSED_KEY = "mango.update-dismissed.v1"
const INITIAL_CHECK_DELAY_MS = 5000
const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000
const RELEASES_TAG_BASE = "https://github.com/fernando-pineda/mango-ade/releases/tag/"
const SEMVER_RE = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/
const NUMERIC_PART_RE = /^(0|[1-9]\d*)$/

export type Check = { kind: "release"; tag: string } | { kind: "none" } | { kind: "error"; text: string }

export type UpdatesState = {
  appVersion: string | null
  check: Check | null
  busy: boolean
  dismissedTag: string | null
}

type Semver = {
  major: number
  minor: number
  patch: number
  prerelease: string[]
}

function parseSemver(raw: string): Semver | null {
  const match = SEMVER_RE.exec(raw.trim())
  if (!match) return null
  const major = Number(match[1])
  const minor = Number(match[2])
  const patch = Number(match[3])
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor) || !Number.isSafeInteger(patch)) return null
  const preRaw = match[4]
  if (preRaw === undefined) return { major, minor, patch, prerelease: [] }
  const prerelease = preRaw.split(".")
  if (prerelease.some((part) => part.length === 0)) return null
  return { major, minor, patch, prerelease }
}

function comparePrerelease(a: string[], b: string[]): number {
  if (a.length === 0 && b.length === 0) return 0
  if (a.length === 0) return 1
  if (b.length === 0) return -1
  const len = Math.min(a.length, b.length)
  for (let i = 0; i < len; i++) {
    const partA = a[i]
    const partB = b[i]
    if (partA === undefined || partB === undefined) break
    const numA = NUMERIC_PART_RE.test(partA) ? Number(partA) : null
    const numB = NUMERIC_PART_RE.test(partB) ? Number(partB) : null
    if (numA !== null && numB !== null) {
      if (numA !== numB) return numA - numB
      continue
    }
    if (numA !== null || numB !== null) return numA !== null ? -1 : 1
    if (partA !== partB) return partA < partB ? -1 : 1
  }
  return a.length - b.length
}

export function isNewerVersion(latestTag: string, appVersion: string): boolean {
  const latest = parseSemver(latestTag)
  const current = parseSemver(appVersion)
  if (!latest || !current) return false
  if (latest.major !== current.major) return latest.major > current.major
  if (latest.minor !== current.minor) return latest.minor > current.minor
  if (latest.patch !== current.patch) return latest.patch > current.patch
  return comparePrerelease(latest.prerelease, current.prerelease) > 0
}

export function availableUpdateTag(state: UpdatesState): string | null {
  if (state.appVersion === null || state.check?.kind !== "release") return null
  const { tag } = state.check
  if (!isNewerVersion(tag, state.appVersion)) return null
  if (state.dismissedTag === tag) return null
  if (state.dismissedTag !== null && parseSemver(state.dismissedTag) !== null && !isNewerVersion(tag, state.dismissedTag)) {
    return null
  }
  return tag
}

export function releaseUrl(tag: string): string {
  return `${RELEASES_TAG_BASE}${encodeURIComponent(tag)}`
}

export const updatesStore = createStore<UpdatesState>({
  appVersion: null,
  check: null,
  busy: false,
  dismissedTag: loadStored(DISMISSED_KEY, v.nullable(v.string()), null),
})

export function dismissUpdate(tag: string): void {
  localStorage.setItem(DISMISSED_KEY, JSON.stringify(tag))
  updatesStore.set({ ...updatesStore.get(), dismissedTag: tag })
}

let inflight: Promise<void> | null = null

async function runCheck(): Promise<void> {
  let appVersion = updatesStore.get().appVersion
  try {
    const versionPromise =
      appVersion === null
        ? loadSettings().then((settings) => {
            appVersion = settings.appVersion
            return appVersion
          })
        : Promise.resolve(appVersion)
    const [, tag] = await Promise.all([versionPromise, latestRelease()])
    const check: Check = tag ? { kind: "release", tag } : { kind: "none" }
    updatesStore.set({ ...updatesStore.get(), appVersion, check, busy: false })
  } catch (error: unknown) {
    const text = error instanceof Error ? error.message : String(error)
    updatesStore.set({ ...updatesStore.get(), appVersion, check: { kind: "error", text }, busy: false })
  }
}

export function checkForUpdates(): Promise<void> {
  if (inflight !== null) return inflight
  updatesStore.set({ ...updatesStore.get(), busy: true })
  const promise = runCheck().finally(() => {
    inflight = null
  })
  inflight = promise
  return promise
}

export function startUpdateChecks(): () => void {
  let stopped = false
  let pending = false

  const trigger = () => {
    if (stopped) return
    if (typeof document !== "undefined" && document.visibilityState !== "visible") {
      pending = true
      return
    }
    pending = false
    checkForUpdates().catch(report)
  }

  const onVisibilityChange = () => {
    if (pending && document.visibilityState === "visible") trigger()
  }

  const initialTimer = setTimeout(trigger, INITIAL_CHECK_DELAY_MS)
  const intervalTimer = setInterval(trigger, CHECK_INTERVAL_MS)
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", onVisibilityChange)
  }

  return () => {
    stopped = true
    clearTimeout(initialTimer)
    clearInterval(intervalTimer)
    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", onVisibilityChange)
    }
  }
}