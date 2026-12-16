import { exit, onBackButtonPress, type OnBackButtonPressPayload } from "@tauri-apps/api/app"
import { isTauri, type PluginListener } from "@tauri-apps/api/core"
import { useEffect } from "react"

import { IS_ANDROID } from "@/lib/platform"
import { report } from "@/lib/report"

export type BackOutcome = "dismissed" | "history" | "exit"

const OVERLAY_SELECTOR = '[role="dialog"], [role="alertdialog"], [role="menu"], [data-trigger]'
const layers: (() => void)[] = []

export function pushBackLayer(close: () => void): () => void {
  layers.push(close)
  return () => {
    const index = layers.lastIndexOf(close)
    if (index >= 0) layers.splice(index, 1)
  }
}

export function handleBack(doc: Document, canGoBack: boolean): BackOutcome {
  const overlays = doc.querySelectorAll<HTMLElement>(OVERLAY_SELECTOR)
  const overlay = overlays.item(overlays.length - 1) as HTMLElement | null
  if (overlay !== null) {
    const focused = doc.activeElement
    const target = focused instanceof HTMLElement && overlay.contains(focused) ? focused : overlay
    target.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true, cancelable: true }))
    return "dismissed"
  }
  const close = layers.pop()
  if (close !== undefined) {
    close()
    return "dismissed"
  }
  return canGoBack ? "history" : "exit"
}

export function onAndroidBack({ canGoBack }: OnBackButtonPressPayload): void {
  const outcome = handleBack(document, canGoBack)
  if (outcome === "history") window.history.back()
  else if (outcome === "exit") exit(0).catch(report)
}

export function useAndroidBackButton(enabled: boolean = IS_ANDROID): void {
  useEffect(() => {
    if (!enabled || !isTauri()) return
    let active = true
    let listener: PluginListener | null = null
    onBackButtonPress(onAndroidBack)
      .then((registered) => {
        if (active) listener = registered
        else void registered.unregister()
      })
      .catch(report)
    return () => {
      active = false
      void listener?.unregister()
    }
  }, [enabled])
}

export function useBackLayer(open: boolean, close: () => void): void {
  useEffect(() => (open ? pushBackLayer(close) : undefined), [open, close])
}
