import { useEffect, useState } from "react"

export const LEFT_EDGE_SWIPE_PX = 28

const SWIPE_THRESHOLD_PX = 48

type VisualViewportMetrics = {
  top: number
  height: number
  keyboardInset: number
}

export function computeVisualViewportMetrics(
  viewport: { readonly height: number; readonly offsetTop: number } | null | undefined,
  innerHeight: number,
): VisualViewportMetrics {
  if (!viewport) return { top: 0, height: innerHeight, keyboardInset: 0 }
  const height = Math.max(0, Math.round(viewport.height))
  const keyboardInset = Math.max(0, Math.round(innerHeight - viewport.height))
  const top = Math.min(Math.max(0, Math.round(viewport.offsetTop)), keyboardInset)
  return { top, height, keyboardInset }
}

function readWindowViewportMetrics(): VisualViewportMetrics {
  if (typeof window === "undefined") return { top: 0, height: 0, keyboardInset: 0 }
  return computeVisualViewportMetrics(window.visualViewport, window.innerHeight)
}

export function useKeyboardInset(): number {
  const [inset, setInset] = useState(0)

  useEffect(() => {
    const viewport = window.visualViewport
    if (!viewport) return
    const update = () => {
      setInset(readWindowViewportMetrics().keyboardInset)
    }
    update()
    viewport.addEventListener("resize", update)
    viewport.addEventListener("scroll", update)
    return () => {
      viewport.removeEventListener("resize", update)
      viewport.removeEventListener("scroll", update)
    }
  }, [])

  return inset
}

export function lockMobileViewport(win: Window, root: HTMLElement): () => void {
  root.dataset.mobileShell = "true"
  let frame = 0

  const apply = () => {
    frame = 0
    if (win.scrollY !== 0 || win.scrollX !== 0) win.scrollTo(0, 0)
    const { top, height } = computeVisualViewportMetrics(win.visualViewport, win.innerHeight)
    root.style.setProperty("--mobile-vv-top", `${String(top)}px`)
    if (height > 0) root.style.setProperty("--mobile-vv-height", `${String(height)}px`)
  }
  const schedule = () => {
    if (frame === 0) frame = win.requestAnimationFrame(apply)
  }

  apply()
  const viewport = win.visualViewport
  viewport?.addEventListener("resize", schedule)
  viewport?.addEventListener("scroll", schedule)
  win.addEventListener("resize", schedule)
  win.addEventListener("scroll", schedule)

  return () => {
    viewport?.removeEventListener("resize", schedule)
    viewport?.removeEventListener("scroll", schedule)
    win.removeEventListener("resize", schedule)
    win.removeEventListener("scroll", schedule)
    if (frame !== 0) win.cancelAnimationFrame(frame)
    delete root.dataset.mobileShell
    root.style.removeProperty("--mobile-vv-top")
    root.style.removeProperty("--mobile-vv-height")
  }
}

export function useMobileViewportLock(): void {
  useEffect(() => lockMobileViewport(window, document.documentElement), [])
}

export function useLeftEdgeSwipe(enabled: boolean, onOpen: () => void) {
  useEffect(() => {
    if (!enabled) return
    let startX = 0
    let startY = 0
    let tracking = false

    const onTouchStart = (event: TouchEvent) => {
      const touch = event.touches[0]
      if (!touch || touch.clientX > LEFT_EDGE_SWIPE_PX) return
      startX = touch.clientX
      startY = touch.clientY
      tracking = true
    }

    const onTouchMove = (event: TouchEvent) => {
      if (!tracking) return
      const touch = event.touches[0]
      if (!touch) return
      const dx = touch.clientX - startX
      const dy = Math.abs(touch.clientY - startY)
      if (dy > dx && dy > 20) {
        tracking = false
        return
      }
      if (dx >= SWIPE_THRESHOLD_PX) {
        tracking = false
        onOpen()
      }
    }

    const onTouchEnd = () => {
      tracking = false
    }

    window.addEventListener("touchstart", onTouchStart, { passive: true })
    window.addEventListener("touchmove", onTouchMove, { passive: true })
    window.addEventListener("touchend", onTouchEnd, { passive: true })
    window.addEventListener("touchcancel", onTouchEnd, { passive: true })
    return () => {
      window.removeEventListener("touchstart", onTouchStart)
      window.removeEventListener("touchmove", onTouchMove)
      window.removeEventListener("touchend", onTouchEnd)
      window.removeEventListener("touchcancel", onTouchEnd)
    }
  }, [enabled, onOpen])
}