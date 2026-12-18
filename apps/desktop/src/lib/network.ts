import { useEffect, useState } from "react"

export function isNavigatorOnline(): boolean {
  if (typeof navigator === "undefined") return true
  const onLine: unknown = navigator.onLine
  return onLine !== false
}

export function useNetworkOnline(): boolean {
  const [online, setOnline] = useState(() => isNavigatorOnline())
  useEffect(() => {
    const setTrue = () => {
      setOnline(true)
    }
    const setFalse = () => {
      setOnline(false)
    }
    window.addEventListener("online", setTrue)
    window.addEventListener("offline", setFalse)
    return () => {
      window.removeEventListener("online", setTrue)
      window.removeEventListener("offline", setFalse)
    }
  }, [])
  return online
}
