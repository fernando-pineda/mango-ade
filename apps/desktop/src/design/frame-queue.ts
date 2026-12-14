export type FrameQueue<T> = { push: (update: (pending: T | null) => T) => void; flush: () => void; cancel: () => void }

export function frameQueue<T>(apply: (value: T) => void): FrameQueue<T> {
  let pending: T | null = null
  let frame = 0
  const cancel = () => {
    if (frame !== 0) cancelAnimationFrame(frame)
    frame = 0
    pending = null
  }
  const flush = () => {
    const value = pending
    cancel()
    if (value !== null) apply(value)
  }
  return {
    push(update) {
      pending = update(pending)
      if (frame === 0) frame = requestAnimationFrame(flush)
    },
    flush,
    cancel,
  }
}
