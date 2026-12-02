import { useEffect, useState } from "react"

export function useDocumentVisible(): boolean {
  const [visible, setVisible] = useState(() =>
    typeof document === "undefined" ? true : document.visibilityState === "visible",
  )
  useEffect(() => {
    if (typeof document === "undefined") return
    const update = () => {
      setVisible(document.visibilityState === "visible")
    }
    document.addEventListener("visibilitychange", update)
    return () => {
      document.removeEventListener("visibilitychange", update)
    }
  }, [])
  return visible
}
