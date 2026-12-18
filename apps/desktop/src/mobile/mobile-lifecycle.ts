import { useEffect, useState } from "react"

export function subscribeAppVisibility(onChange: (active: boolean) => void): () => void {
  const setHidden = () => {
    onChange(false)
  }
  const syncVisible = () => {
    onChange(document.visibilityState !== "hidden")
  }
  document.addEventListener("visibilitychange", syncVisible)
  window.addEventListener("pagehide", setHidden)
  window.addEventListener("pageshow", syncVisible)
  return () => {
    document.removeEventListener("visibilitychange", syncVisible)
    window.removeEventListener("pagehide", setHidden)
    window.removeEventListener("pageshow", syncVisible)
  }
}

export function subscribeMobileForeground(onChange: (active: boolean) => void): () => void {
  const stopVisibility = subscribeAppVisibility(onChange)
  const setInactive = () => {
    onChange(false)
  }
  const syncVisible = () => {
    onChange(document.visibilityState !== "hidden")
  }
  window.addEventListener("blur", setInactive)
  window.addEventListener("focus", syncVisible)
  return () => {
    stopVisibility()
    window.removeEventListener("blur", setInactive)
    window.removeEventListener("focus", syncVisible)
  }
}

export function useMobileForeground(): boolean {
  const [active, setActive] = useState(() => document.visibilityState !== "hidden")
  useEffect(() => subscribeMobileForeground(setActive), [])
  return active
}
