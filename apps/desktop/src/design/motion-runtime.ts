import { createStore } from "@/lib/store"

import { frameAt, motionBase, motionTiming, pathFrameAt, type MotionBase } from "./motion-spec"
import { easingCss } from "./spring"
import { designStore } from "./store"
import type { MotionSpec } from "./types"

export type Playback = { target: string | null; playing: boolean; progress: number; durationMs: number }

const IDLE: Playback = { target: null, playing: false, progress: 0, durationMs: 0 }

export const playbackStore = createStore<Playback>(IDLE)

type Running = { element: HTMLElement; animations: Animation[]; span: number }

let running: Running[] = []
let ticker = 0

function span(spec: MotionSpec): number {
  return spec.delayMs + spec.durationMs
}

export function animateElement(element: HTMLElement, spec: MotionSpec, base?: MotionBase): Animation[] {
  const timing = motionTiming(spec, easingCss(spec))
  const animations: Animation[] = []
  const frames = [frameAt(spec, 0, base), frameAt(spec, 1, base)]
  try {
    if (Object.keys(frames[0] ?? {}).length > 0) animations.push(element.animate(frames, timing))
    const from = pathFrameAt(spec, 0)
    const to = pathFrameAt(spec, 1)
    if (from !== null && to !== null) for (const path of element.querySelectorAll<SVGPathElement>(":scope > svg [data-vector-path]")) animations.push(path.animate([from, to], timing))
  } catch {
    const fallback = { ...timing, easing: "cubic-bezier(0.25, 0.1, 0.25, 1)" }
    if (Object.keys(frames[0] ?? {}).length > 0) animations.push(element.animate(frames, fallback))
  }
  return animations
}

function tick() {
  ticker = 0
  const first = running[0]?.animations[0]
  const state = playbackStore.get()
  if (first === undefined || !state.playing) return
  if (!running.some((entry) => entry.element.isConnected)) {
    stopMotion()
    return
  }
  const longest = Math.max(1, ...running.map((entry) => entry.span))
  const time = Number(first.currentTime ?? 0)
  const looping = running.some((entry) => entry.animations.some((animation) => animation.effect?.getTiming().iterations === Infinity))
  const progress = looping ? (time % longest) / longest : Math.min(1, time / longest)
  const finished = running.every((entry) => entry.animations.every((animation) => animation.playState === "finished"))
  playbackStore.set({ ...state, progress: finished ? 1 : progress, playing: !finished })
  if (!finished) ticker = requestAnimationFrame(tick)
}

export function stopMotion() {
  cancelAnimationFrame(ticker)
  ticker = 0
  for (const entry of running) for (const animation of entry.animations) animation.cancel()
  running = []
  if (playbackStore.get() !== IDLE) playbackStore.set(IDLE)
}

export function playMotions(target: string, items: readonly { element: HTMLElement; spec: MotionSpec; base?: MotionBase }[]) {
  stopMotion()
  running = items.map(({ element, spec, base }) => ({ element, animations: animateElement(element, spec, base), span: span(spec) })).filter((entry) => entry.animations.length > 0)
  if (running.length === 0) return
  playbackStore.set({ target, playing: true, progress: 0, durationMs: Math.max(...running.map((entry) => entry.span)) })
  ticker = requestAnimationFrame(tick)
}

export function pauseMotion() {
  for (const entry of running) for (const animation of entry.animations) animation.pause()
  cancelAnimationFrame(ticker)
  ticker = 0
  const state = playbackStore.get()
  if (state.target !== null) playbackStore.set({ ...state, playing: false })
}

export function resumeMotion() {
  const state = playbackStore.get()
  if (state.target === null || running.length === 0) return
  for (const entry of running) for (const animation of entry.animations) animation.play()
  playbackStore.set({ ...state, playing: true })
  ticker = requestAnimationFrame(tick)
}

export function scrubMotion(fraction: number) {
  const state = playbackStore.get()
  if (state.target === null) return
  const clamped = Math.min(1, Math.max(0, fraction))
  const longest = Math.max(1, ...running.map((entry) => entry.span))
  for (const entry of running) {
    for (const animation of entry.animations) {
      animation.pause()
      animation.currentTime = clamped * longest
    }
  }
  cancelAnimationFrame(ticker)
  ticker = 0
  playbackStore.set({ ...state, playing: false, progress: clamped })
}

export function playPage(page: number) {
  const entry = designStore.get().cache.get(page)
  if (entry === undefined) return
  const items = entry.nodes.flatMap((node) => {
    const element = node.motion == null ? null : canvasElement(page, node.id)
    return element === null || node.motion == null ? [] : [{ element, spec: node.motion, base: motionBase(node) }]
  })
  playMotions("page:" + String(page), items)
}

export function canvasElement(page: number, id: string): HTMLElement | null {
  return document.querySelector<HTMLElement>('[data-design-world] [data-page-id="' + String(page) + '"] [data-node-id="' + id + '"]')
}
