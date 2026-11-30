import { useState, type Ref } from "react"

import { renameTo } from "@/actions"
import { HaloInput } from "@/components/ui/halo-input"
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
    <HaloInput
      ref={ref}
      aria-label="Session name"
      className="text-[13px] md:text-[13px]"
      data-rename={entry.key}
      innerRowClassName="h-6 min-h-0 px-2 py-0"
      invalid={invalid}
      shellClassName="min-w-0 flex-1"
      translucent={false}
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
