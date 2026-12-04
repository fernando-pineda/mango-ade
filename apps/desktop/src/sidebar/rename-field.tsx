import { useState, type Ref } from "react"
import { Input } from "rift-ds"

import { renameTo } from "@/actions"
import { report } from "@/lib/report"
import type { SessionEntry } from "@/state/places"

import "./sidebar.css"

export function RenameField({ entry, ref, onDone }: { entry: SessionEntry; ref: Ref<HTMLInputElement>; onDone: () => void }) {
  const [name, setName] = useState(entry.session.name)
  const [invalid, setInvalid] = useState(false)
  const [saving, setSaving] = useState(false)

  const save = async () => {
    const trimmed = name.trim()
    if (trimmed === "") {
      setInvalid(true)
      return
    }
    setSaving(true)
    try {
      if (trimmed !== entry.session.name) await renameTo(entry.key, trimmed)
      onDone()
    } catch (error) {
      report(error)
      setInvalid(true)
      setSaving(false)
    }
  }

  return (
    <Input
      ref={ref}
      aria-label="Session name"
      className="session-row-name"
      data-rename={entry.key}
      error={invalid}
      size="compact"
      value={name}
      onBlur={onDone}
      onChange={(event) => {
        setName(event.target.value)
        setInvalid(false)
      }}
      onFocus={(event) => {
        event.currentTarget.select()
      }}
      onKeyDown={(event) => {
        event.stopPropagation()
        if (event.key === "Enter" && !saving) void save()
        if (event.key === "Escape") onDone()
      }}
      onPointerDown={(event) => {
        event.stopPropagation()
      }}
    />
  )
}
