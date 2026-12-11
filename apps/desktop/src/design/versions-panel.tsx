import { RiCloseLine } from "@remixicon/react"
import { useEffect, useState } from "react"

import { Button } from "@/components/base/buttons/button"

import { RiHistoryLine, RiSaveLine } from "./icons"
import { ConfirmDialog } from "./dialogs"
import { designStore, loadVersions, restore, saveVersion } from "./store"
import type { Version } from "./types"

function when(ms: number): string {
  return new Date(ms).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })
}

export function VersionsPanel({ onClose }: { onClose: () => void }) {
  const versions = designStore.use((state) => state.versions)
  const [name, setName] = useState("")
  const [restoring, setRestoring] = useState<Version | null>(null)
  useEffect(() => {
    void loadVersions()
  }, [])
  const save = () => {
    const trimmed = name.trim()
    if (trimmed === "") return
    void saveVersion(trimmed)
    setName("")
  }
  return (
    <div className="absolute top-2 right-2 bottom-2 z-30 flex w-80 flex-col overflow-hidden rounded-2xl border border-separator-border bg-background-primary-default shadow-[0_16px_40px_-12px_rgb(0_0_0/0.25)]" data-design-versions="">
      <div className="flex h-11 shrink-0 items-center gap-2 border-b border-separator-border px-3">
        <RiHistoryLine aria-hidden className="text-foreground-icon-secondary" size={16} />
        <span className="text-body-medium text-text-primary">Version history</span>
        <button aria-label="Close version history" className="ms-auto flex size-7 items-center justify-center rounded-lg text-foreground-icon-secondary hover:bg-background-tertiary-default" type="button" onClick={onClose}>
          <RiCloseLine aria-hidden size={16} />
        </button>
      </div>
      <div className="flex shrink-0 gap-1.5 border-b border-separator-border p-3">
        <input
          aria-label="Version name"
          className="h-8 min-w-0 flex-1 rounded-lg bg-background-tertiary-default px-2.5 text-body-2-regular text-text-primary outline-none placeholder:text-text-placeholder focus:ring-2 focus:ring-border-focus-ring"
          maxLength={128}
          placeholder="Name this version"
          value={name}
          onChange={(event) => {
            setName(event.target.value)
          }}
          onKeyDown={(event) => {
            event.stopPropagation()
            if (event.key === "Enter") save()
          }}
        />
        <Button disabled={name.trim() === ""} leadingIcon={RiSaveLine} size="small" onClick={save}>
          Save
        </Button>
      </div>
      <ol className="min-h-0 flex-1 overflow-y-auto p-2">
        {versions.length === 0 ? <li className="px-2 py-1 text-caption-1-regular text-text-tertiary">No versions yet. Mango also saves one automatically while you work.</li> : null}
        {versions.map((version) => (
          <li key={version.id} className="group flex items-center gap-2 rounded-xl px-2 py-2 hover:bg-background-tertiary-default" data-design-version={version.id}>
            <div className="flex min-w-0 flex-1 flex-col">
              <span className="flex items-center gap-1.5">
                <span className="truncate text-body-2-medium text-text-primary">{version.name}</span>
                {version.auto ? <span className="shrink-0 rounded-md bg-background-tertiary-default px-1.5 text-caption-2-medium text-text-tertiary">Auto</span> : null}
              </span>
              <span className="text-caption-2-regular text-text-tertiary">
                {when(version.createdAtMs)} · {version.pageCount} pages · {version.nodeCount} layers
              </span>
            </div>
            <Button
              className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
              size="xs"
              variant="secondary"
              onClick={() => {
                setRestoring(version)
              }}
            >
              Restore
            </Button>
          </li>
        ))}
      </ol>
      {restoring !== null ? (
        <ConfirmDialog
          action="Restore"
          body={`Pages and components go back to ${restoring.name}. The current state is saved as a version first.`}
          title={`Restore ${restoring.name}?`}
          onClose={() => {
            setRestoring(null)
          }}
          onConfirm={() => {
            void restore(restoring.id)
          }}
        />
      ) : null}
    </div>
  )
}
