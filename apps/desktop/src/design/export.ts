import { IS_IOS } from "@/lib/platform"

import { downloadBlob } from "./files"
import * as ipc from "./ipc"
import { designStore, notify, reportError, update } from "./store"
import { frameShots, type FrameShot } from "./deliver"
import type { Theme } from "./types"

export function exportName(shot: Pick<FrameShot, "nodeId" | "theme">): string {
  const stem = shot.nodeId.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "") || "frame"
  return `${stem}-${shot.theme}`
}

function toBase64(bytes: Uint8Array): string {
  let binary = ""
  for (let at = 0; at < bytes.length; at += 0x8000) binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000))
  return btoa(binary)
}

function bytesOf(base64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let at = 0; at < binary.length; at += 1) bytes[at] = binary.charCodeAt(at)
  return bytes
}

export async function toPng(mime: string, bytes: Uint8Array<ArrayBuffer>): Promise<Blob> {
  const source = new Blob([bytes], { type: mime })
  if (mime === "image/png") return source
  const bitmap = await createImageBitmap(source)
  const canvas = document.createElement("canvas")
  canvas.width = bitmap.width
  canvas.height = bitmap.height
  canvas.getContext("2d")?.drawImage(bitmap, 0, 0)
  bitmap.close()
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob === null) reject(new Error("could not encode the PNG"))
      else resolve(blob)
    }, "image/png")
  })
}

async function share(files: File[]) {
  if (typeof navigator.canShare === "function" && navigator.canShare({ files })) {
    await navigator.share({ files })
    return
  }
  for (const item of files) downloadBlob(item.name, item)
}

export async function exportFrames(nodeIds: readonly string[], theme: Theme): Promise<void> {
  const { place, journey } = designStore.get()
  if (place === null || journey === null) return
  const shots = frameShots(journey, nodeIds, theme)
  if (shots.length === 0) {
    notify("Select a screen frame to export.")
    return
  }
  update(() => ({ busy: true }))
  try {
    const pngs = await Promise.all(
      shots.map(async (shot) => {
        const data = await ipc.getAsset(place, journey.id, shot.assetId)
        return { name: exportName(shot), blob: await toPng(data.asset.mime, bytesOf(data.bytes)) }
      }),
    )
    if (IS_IOS) {
      await share(pngs.map((png) => new File([png.blob], `${png.name}.png`, { type: "image/png" }))).catch((error: unknown) => {
        if (!(error instanceof DOMException && error.name === "AbortError")) throw error
      })
      return
    }
    const frames = await Promise.all(pngs.map(async (png) => ({ name: png.name, data: toBase64(new Uint8Array(await png.blob.arrayBuffer())) })))
    const saved = await ipc.exportFramesPng(frames)
    if (saved !== null) notify(`Saved ${String(saved.length)} PNG${saved.length === 1 ? "" : "s"} to ${saved[0]?.replace(/[\\/][^\\/]*$/, "") ?? "the folder"}`)
  } catch (error) {
    reportError(error)
  } finally {
    update(() => ({ busy: false }))
  }
}
