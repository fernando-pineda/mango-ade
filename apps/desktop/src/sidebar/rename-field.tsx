import { useState, type Ref } from "react"

import { renameTo } from "@/actions"
import { Input } from "@/components/base/input/input"
import { report } from "@/lib/report"
import type { SessionEntry } from "@/state/places"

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
      className="min-w-0 flex-1"
      data-rename={entry.key}
      fieldClassName="h-6 py-0"
      isInvalid={invalid}
      size="small"
      value={name}
      onBlur={onDone}
      onChange={(value) => {
        setName(value)
        setInvalid(false)
      }}
      onFocus={(event) => {
        event.currentTarget.select()
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter" && !saving) void save()
        if (event.key === "Escape") onDone()
      }}
      onPointerDown={(event) => {
        event.stopPropagation()
      }}
    />
  )
}
