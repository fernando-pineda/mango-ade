import { useEffect, useState } from "react"

export function subscribeMobileForeground(onChange: (active: boolean) => void): () => void {
  const setInactive = () => {
    onChange(false)
  }
  const syncVisible = () => {
    onChange(document.visibilityState !== "hidden")
  }
  document.addEventListener("visibilitychange", syncVisible)
  window.addEventListener("pagehide", setInactive)
  window.addEventListener("blur", setInactive)
  window.addEventListener("pageshow", syncVisible)
  window.addEventListener("focus", syncVisible)
  return () => {
    document.removeEventListener("visibilitychange", syncVisible)
    window.removeEventListener("pagehide", setInactive)
    window.removeEventListener("blur", setInactive)
    window.removeEventListener("pageshow", syncVisible)
    window.removeEventListener("focus", syncVisible)
  }
}

export function useMobileForeground(): boolean {
  const [active, setActive] = useState(() => document.visibilityState !== "hidden")
  useEffect(() => subscribeMobileForeground(setActive), [])
  return active
}
