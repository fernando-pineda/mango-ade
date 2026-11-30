import { useEffect, useState } from "react"

import { FileIcon } from "@/components/animate-ui/icons/file"
import { FolderIcon } from "@/components/animate-ui/icons/folder"
import { previewFile, readImage, type FileEntry, type FilePreview, type PlaceId } from "@/lib/ipc"

import { formatModified, formatSize } from "./format"

type Shown =
  | { path: string; preview: FilePreview; image: string | null; error: null }
  | { path: string; preview: null; image: null; error: string }

function useShown(place: PlaceId, path: string | null): Shown | null {
  const [shown, setShown] = useState<Shown | null>(null)

  useEffect(() => {
    if (path === null) return
    let current = true
    let url: string | null = null
    const load = async () => {
      const preview = await previewFile(place, path)
      const image = preview.kind === "image" ? URL.createObjectURL(new Blob([await readImage(place, path)])) : null
      if (current) {
        url = image
        setShown({ path, preview, image, error: null })
      } else if (image !== null) {
        URL.revokeObjectURL(image)
      }
    }
    load().catch((failure: unknown) => {
      if (current) setShown({ path, preview: null, image: null, error: String(failure) })
    })
    return () => {
      current = false
      if (url !== null) URL.revokeObjectURL(url)
    }
  }, [place, path])

  return shown !== null && shown.path === path ? shown : null
}

function Details({ entry }: { entry: FileEntry }) {
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[12px]">
      <dt className="text-muted-foreground">Size</dt>
      <dd className="tabular-nums">{entry.kind === "directory" ? "—" : formatSize(entry.size)}</dd>
      <dt className="text-muted-foreground">Modified</dt>
      <dd className="tabular-nums">{formatModified(entry.modifiedMs)}</dd>
    </dl>
  )
}

function Body({ shown }: { shown: Shown | null }) {
  const [broken, setBroken] = useState<string | null>(null)
  if (shown === null) return <p className="text-muted-foreground">Loading…</p>
  if (shown.error !== null) return <p className="text-destructive">{shown.error}</p>
  const { preview, image } = shown
  if (image !== null) {
    if (broken === image) return <p className="text-muted-foreground">This image cannot be shown.</p>
    return (
      <img
        alt=""
        className="max-h-full max-w-full rounded-md object-contain"
        src={image}
        onError={() => {
          setBroken(image)
        }}
      />
    )
  }
  if (preview.kind === "text") {
    return (
      <div className="flex min-h-0 flex-col gap-2">
        <pre className="min-h-0 flex-1 overflow-auto rounded-md bg-muted/40 p-2 font-mono text-[12px] leading-relaxed whitespace-pre-wrap break-all">
          {preview.text}
        </pre>
        {preview.truncated ? (
          <p className="text-[12px] text-muted-foreground">Only the start of the file is shown.</p>
        ) : null}
      </div>
    )
  }
  return <p className="text-muted-foreground">{preview.kind === "video" ? "Video files are not previewed." : "No preview for this file."}</p>
}

export function FilePreview({ place, entry, path }: { place: PlaceId; entry: FileEntry | null; path: string | null }) {
  const previewed = entry !== null && entry.kind !== "directory" && entry.readable ? path : null
  const shown = useShown(place, previewed)

  if (entry === null) {
    return <aside className="flex w-80 shrink-0 items-center justify-center text-muted-foreground">Select a file to preview it.</aside>
  }
  const Icon = entry.kind === "directory" ? FolderIcon : FileIcon
  return (
    <aside aria-label="Preview" className="flex min-h-0 w-80 shrink-0 flex-col gap-3 border-l pl-4" data-slot="file-preview">
      <div className="flex min-w-0 items-center gap-2">
        <Icon className="shrink-0 text-muted-foreground" size={16} />
        <span className="min-w-0 truncate font-medium">{entry.name}</span>
      </div>
      <Details entry={entry} />
      <div className="flex min-h-0 flex-1 flex-col">
        {previewed === null ? (
          <p className="text-muted-foreground">{entry.readable ? "" : "This file cannot be read."}</p>
        ) : (
          <Body shown={shown} />
        )}
      </div>
    </aside>
  )
}
