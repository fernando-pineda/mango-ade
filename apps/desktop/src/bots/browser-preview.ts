import {
  DISPLAY_DELTA,
  DISPLAY_KEY,
  DISPLAY_LIVE,
  DISPLAY_PAGE,
  isDisplayActive,
  parseDisplayPage,
  unwatchDisplay,
  watchDisplay,
  type DisplayPage,
  type DisplayTarget,
} from "@/lib/ipc"
import { report } from "@/lib/report"

export const PREVIEW_POLL_MS = 4000

type Decoder = { decode: (key: boolean, data: Uint8Array) => void; restart: () => void }

export function previewDisplay(
  target: DisplayTarget,
  decoder: Decoder,
  handlers: { onPage: (page: DisplayPage) => void; onEnd: () => void },
): () => void {
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let leave: (() => void) | null = null

  const schedule = () => {
    if (!stopped) timer = setTimeout(() => void check(), PREVIEW_POLL_MS)
  }

  const check = async () => {
    const run: { viewer: number | null; over: boolean } = { viewer: null, over: false }
    const ended = () => run.over
    const end = () => {
      if (ended()) return
      run.over = true
      leave = null
      if (run.viewer !== null) unwatchDisplay(run.viewer).catch(report)
      handlers.onEnd()
      schedule()
    }
    leave = end
    try {
      const active = await isDisplayActive(target)
      if (ended()) return
      if (!active) {
        end()
        return
      }
      const id = await watchDisplay(target, false, null, (tag, bytes) => {
        if (ended()) return
        if (tag === DISPLAY_KEY || tag === DISPLAY_DELTA) decoder.decode(tag === DISPLAY_KEY, bytes)
        else if (tag === DISPLAY_LIVE) decoder.restart()
        else if (tag === DISPLAY_PAGE) {
          const page = parseDisplayPage(bytes)
          if (page) handlers.onPage(page)
        } else end()
      })
      if (ended()) unwatchDisplay(id).catch(report)
      else run.viewer = id
    } catch (error) {
      report(error)
      end()
    }
  }

  void check()
  return () => {
    stopped = true
    clearTimeout(timer)
    leave?.()
  }
}
