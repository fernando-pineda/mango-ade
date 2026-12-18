import { useSyncExternalStore } from "react"

function subscribe(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange)
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] })
  return () => {
    observer.disconnect()
  }
}

function snapshot(): boolean {
  return document.documentElement.classList.contains("dark")
}

export function useDarkMode(): boolean {
  return useSyncExternalStore(subscribe, snapshot, () => true)
}
