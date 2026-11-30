import { getCurrentWindow } from "@tauri-apps/api/window"

import { report } from "@/lib/report"

export async function watchFullscreen(): Promise<void> {
  const window = getCurrentWindow()
  const refresh = async () => {
    document.documentElement.toggleAttribute("data-fullscreen", await window.isFullscreen())
  }
  await window.onResized(() => {
    refresh().catch(report)
  })
  await refresh()
}
