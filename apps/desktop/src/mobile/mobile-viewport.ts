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
  const top = Math.max(0, Math.round(viewport.offsetTop))
  const keyboardInset = Math.max(0, Math.round(innerHeight - viewport.height))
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

export function useMobileViewportLock(): void {
  useEffect(() => {
    const root = document.documentElement
    root.dataset.mobileShell = "true"

    const sync = () => {
      if (window.scrollY !== 0 || window.scrollX !== 0) window.scrollTo(0, 0)
      const { top, height } = readWindowViewportMetrics()
      root.style.setProperty("--mobile-vv-top", `${String(top)}px`)
      if (height > 0) root.style.setProperty("--mobile-vv-height", `${String(height)}px`)
    }

    sync()
    const viewport = window.visualViewport
    viewport?.addEventListener("resize", sync)
    viewport?.addEventListener("scroll", sync)
    window.addEventListener("resize", sync)
    window.addEventListener("scroll", sync)

    return () => {
      viewport?.removeEventListener("resize", sync)
      viewport?.removeEventListener("scroll", sync)
      window.removeEventListener("resize", sync)
      window.removeEventListener("scroll", sync)
      delete root.dataset.mobileShell
      root.style.removeProperty("--mobile-vv-top")
      root.style.removeProperty("--mobile-vv-height")
    }
  }, [])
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