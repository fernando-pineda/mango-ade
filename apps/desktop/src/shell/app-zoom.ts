import { zoomApp, zoomLevel, type ZoomChange } from "@/lib/ipc"
import { report } from "@/lib/report"
import { showZoom } from "@/shell/zoom-toast"

function applyZoom(percent: number) {
  document.documentElement.style.setProperty("--app-zoom", String(percent / 100))
}

export async function startAppZoom(): Promise<void> {
  applyZoom(await zoomLevel())
}

export function changeAppZoom(change: ZoomChange) {
  zoomApp(change).then((percent) => {
    applyZoom(percent)
    showZoom(percent)
  }, report)
}
