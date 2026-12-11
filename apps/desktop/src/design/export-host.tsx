import { lazy, Suspense } from "react"

import { exportStore } from "./signals"

const ExportDialog = lazy(() => import("./export-dialog"))
const FigmaImportDialog = lazy(() => import("./export-dialog").then((module) => ({ default: module.FigmaImportDialog })))

function close() {
  exportStore.set(null)
}

export function ExportHost() {
  const open = exportStore.use((value) => value)
  if (open === null) return null
  return <Suspense fallback={null}>{open === "figma-import" ? <FigmaImportDialog onClose={close} /> : <ExportDialog initial={open} onClose={close} />}</Suspense>
}
