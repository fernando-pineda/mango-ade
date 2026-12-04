import { useEffect, useState } from "react"
import { CodeBlock, DescriptionList, EmptyState, Icon, Text } from "rift-ds"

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
    <DescriptionList
      items={[
        { term: "Size", details: entry.kind === "directory" ? "—" : formatSize(entry.size) },
        { term: "Modified", details: formatModified(entry.modifiedMs) },
      ]}
      layout="inline"
      size="compact"
      termWidth="narrow"
    />
  )
}

function Body({ shown }: { shown: Shown | null }) {
  const [broken, setBroken] = useState<string | null>(null)
  if (shown === null) return <Text tone="neutral">Loading…</Text>
  if (shown.error !== null) return <Text tone="error">{shown.error}</Text>
  const { preview, image } = shown
  if (image !== null) {
    if (broken === image) return <Text tone="neutral">This image cannot be shown.</Text>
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
        <CodeBlock className="min-h-0 flex-1" code={preview.text} codeLabel="File contents" />
        {preview.truncated ? (
          <Text tier="caption" tone="neutral">
            Only the start of the file is shown.
          </Text>
        ) : null}
      </div>
    )
  }
  return <Text tone="neutral">{preview.kind === "video" ? "Video files are not previewed." : "No preview for this file."}</Text>
}

export function FilePreview({ place, entry, path }: { place: PlaceId; entry: FileEntry | null; path: string | null }) {
  const previewed = entry !== null && entry.kind !== "directory" && entry.readable ? path : null
  const shown = useShown(place, previewed)

  if (entry === null) {
    return (
      <aside className="flex w-80 shrink-0 items-center justify-center">
        <EmptyState icon="preview" size="compact" title="Select a file to preview it." />
      </aside>
    )
  }
  return (
    <aside aria-label="Preview" className="flex min-h-0 w-80 shrink-0 flex-col gap-3 border-l pl-4" data-slot="file-preview">
      <div className="flex min-w-0 items-center gap-2">
        <Icon className="shrink-0" name={entry.kind === "directory" ? "folder" : "draft"} tone="neutral" />
        <Text truncate as="span" className="min-w-0" weight="emphasis">
          {entry.name}
        </Text>
      </div>
      <Details entry={entry} />
      <div className="flex min-h-0 flex-1 flex-col">
        {previewed === null ? (
          <Text tone="neutral">{entry.readable ? "" : "This file cannot be read."}</Text>
        ) : (
          <Body shown={shown} />
        )}
      </div>
    </aside>
  )
}
