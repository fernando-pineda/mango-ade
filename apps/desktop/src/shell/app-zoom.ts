import { zoomApp, zoomLevel, type ZoomChange } from "@/lib/ipc"
import { report } from "@/lib/report"
import { showZoom } from "@/shell/zoom-toast"

let factor = 1

function applyZoom(percent: number) {
  factor = percent / 100
  document.documentElement.style.setProperty("--app-zoom", String(factor))
}

export function appZoomFactor(): number {
  return factor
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
