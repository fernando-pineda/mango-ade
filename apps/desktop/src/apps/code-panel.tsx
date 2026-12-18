import { RiAddLine, RiFileCodeLine, RiSaveLine } from "@remixicon/react"
import { useEffect, useRef, useState } from "react"

import { Button } from "@/components/base/buttons/button"
import { Input } from "@/components/base/input/input"
import { PendingGlyph } from "@/components/pending-glyph"
import type { PlaceId } from "@/lib/ipc"
import { cx } from "@/utils/cx"

import { getApp, type App, type AppFile } from "./ipc"
import { changedFiles, mergeFiles } from "./source"
import { patchApp } from "./store"

export function CodePanel({ place, app, className }: { place: PlaceId; app: App; className?: string }) {
  const [files, setFiles] = useState<readonly AppFile[] | null>(null)
  const [active, setActive] = useState<string | null>(null)
  const [edits, setEdits] = useState<ReadonlyMap<string, string>>(new Map())
  const [newPath, setNewPath] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const dirty = files !== null && changedFiles(files, edits).length > 0
  const latest = useRef({ files, edits })
  useEffect(() => {
    latest.current = { files, edits }
  }, [files, edits])

  useEffect(() => {
    let alive = true
    getApp(place, app.slug).then(
      (detail) => {
        if (!alive) return
        const merged = mergeFiles(latest.current.files, detail.files, latest.current.edits)
        setFiles(merged.files)
        setEdits(merged.edits)
        setActive((current) => (merged.files.some((file) => file.path === current) ? current : detail.app.entry))
      },
      (failure: unknown) => {
        if (alive) setError(String(failure))
      },
    )
    return () => {
      alive = false
    }
  }, [place, app.slug, app.updatedAtMs])

  const current = files?.find((file) => file.path === active) ?? null
  const text = active === null ? "" : (edits.get(active) ?? current?.text ?? "")

  const save = () => {
    if (files === null) return
    const changed = changedFiles(files, edits)
    if (changed.length === 0) return
    setBusy(true)
    setError(null)
    patchApp(place, app.slug, { files: changed }).then(
      () => {
        setBusy(false)
      },
      (failure: unknown) => {
        setBusy(false)
        setError(String(failure))
      },
    )
  }

  const addFile = (event: React.SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault()
    const path = newPath.trim()
    const valid = path !== "" && path.split("/").every((segment) => segment !== "" && !segment.startsWith(".") && /^[A-Za-z0-9._-]+$/.test(segment))
    if (!valid || files?.some((file) => file.path === path) === true) {
      setError("Use a new relative path such as app.js or assets/style.css.")
      return
    }
    setFiles([...(files ?? []), { path, bytes: 0, text: "", base64: null }])
    setEdits(new Map(edits).set(path, ""))
    setActive(path)
    setNewPath("")
    setError(null)
  }

  return (
    <section aria-label="App source" className={cx("flex min-h-0 flex-col", className)} data-app-code="">
      <header className="flex h-11 shrink-0 items-center gap-2 border-b border-separator-border ps-3 pe-2">
        <RiFileCodeLine aria-hidden className="size-4 text-foreground-icon-secondary" />
        <span className="flex-1 truncate text-body-2-medium text-text-primary">Source</span>
        <Button
          aria-busy={busy || undefined}
          data-app-code-save=""
          disabled={!dirty || busy}
          leadingIcon={busy ? PendingGlyph : RiSaveLine}
          size="small"
          onClick={save}
        >
          Save
        </Button>
      </header>
      {error === null ? null : (
        <p className="border-b border-separator-border px-3 py-2 text-caption-1-regular break-words text-text-destructive" role="alert">
          {error}
        </p>
      )}
      {files === null ? (
        <div className="flex flex-1 items-center justify-center text-foreground-icon-tertiary">
          <PendingGlyph className="size-5" />
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col">
          <div aria-label="Files" className="flex shrink-0 gap-1 overflow-x-auto border-b border-separator-border px-2 py-1.5" role="tablist">
            {files.map((file) => {
              const selected = file.path === active
              const edited = edits.has(file.path) && edits.get(file.path) !== file.text
              return (
                <button
                  key={file.path}
                  aria-selected={selected}
                  className={cx(
                    "flex h-7 shrink-0 items-center gap-1 rounded-lg px-2 font-mono text-caption-1-regular transition-colors",
                    selected ? "bg-background-tertiary-default text-text-primary" : "text-text-secondary hover:bg-background-secondary-hover hover:text-text-primary",
                  )}
                  data-app-file={file.path}
                  role="tab"
                  type="button"
                  onClick={() => {
                    setActive(file.path)
                  }}
                >
                  {file.path}
                  {edited ? <span aria-label="edited" className="size-1.5 rounded-full bg-accent-500" /> : null}
                </button>
              )
            })}
          </div>
          {current !== null && current.text === null ? (
            <p className="p-4 text-body-2-regular text-text-secondary">
              {current.base64 === null ? "Large file" : "Binary file"}, {current.bytes} bytes. Replace it with an agent or the app tools.
            </p>
          ) : (
            <textarea
              aria-label={active ?? "File"}
              className="min-h-0 flex-1 resize-none border-0 bg-background-primary-default p-3 font-mono text-[12.5px] leading-5 text-text-primary outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring focus-visible:ring-inset"
              data-app-editor=""
              spellCheck={false}
              value={text}
              onChange={(event) => {
                if (active !== null) setEdits(new Map(edits).set(active, event.target.value))
              }}
              onKeyDown={(event) => {
                if ((event.metaKey || event.ctrlKey) && event.key === "s") {
                  event.preventDefault()
                  save()
                }
              }}
            />
          )}
          <form className="flex shrink-0 items-center gap-2 border-t border-separator-border p-2" onSubmit={addFile}>
            <Input aria-label="New file path" className="flex-1" placeholder="new-file.js" size="small" value={newPath} onChange={setNewPath} />
            <Button iconOnly aria-label="Add file" leadingIcon={RiAddLine} size="small" type="submit" variant="secondary" />
          </form>
        </div>
      )}
    </section>
  )
}

