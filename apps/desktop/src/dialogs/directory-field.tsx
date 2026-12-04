import { useEffect, useId, useRef, useState } from "react"
import { Combobox, Icon, IconButton, type ComboboxOption, type ComboboxOptionGroup } from "rift-ds"

import { homeDir, listFolders, type PlaceId } from "@/lib/ipc"
import { report } from "@/lib/report"
import { recentDirs } from "@/state/recent-dirs"

import { childOf, expandHome, parentOf, splitTyped, withTilde, withoutTrailingSlash } from "./directory-path"

const MAX_SUGGESTIONS = 100

const homes = new Map<PlaceId, Promise<string>>()

export function placeHome(place: PlaceId): Promise<string> {
  let home = homes.get(place)
  if (!home) {
    home = homeDir(place)
    homes.set(place, home)
    home.catch(() => homes.delete(place))
  }
  return home
}

export function usePlaceHome(place: PlaceId | undefined): string | null {
  const [found, setFound] = useState<{ place: PlaceId; home: string } | null>(null)
  useEffect(() => {
    if (place === undefined) return
    let current = true
    placeHome(place).then((home) => {
      if (current) setFound({ place, home })
    }, report)
    return () => {
      current = false
    }
  }, [place])
  return found !== null && found.place === place ? found.home : null
}

type Listing = { place: PlaceId; dir: string; folders: readonly string[]; error: string | null }

type Entry = { key: string; path: string; name: string }

export function DirectoryField({
  place,
  value,
  home,
  emptyLabel = "~",
  onValueChange,
}: {
  place: PlaceId
  value: string
  home: string | null
  emptyLabel?: string
  onValueChange: (value: string) => void
}) {
  const inputId = useId()
  const rootRef = useRef<HTMLDivElement>(null)
  const refocus = useRef(false)
  const [generation, setGeneration] = useState(0)
  const [open, setOpen] = useState(false)
  const [base, setBase] = useState<string | null>(null)
  const [query, setQuery] = useState("")
  const [listing, setListing] = useState<Listing | null>(null)

  const root = home === null ? null : withoutTrailingSlash(home)
  const typed = query.includes("/") ? splitTyped(query) : null
  const typedDir = typed === null ? null : withoutTrailingSlash(expandHome(typed.parent, home))
  const dir = typedDir !== null && typedDir.startsWith("/") ? typedDir : (base ?? root)
  const needle = (typed === null ? query : typed.prefix).toLowerCase()

  useEffect(() => {
    if (!open || dir === null) return
    let current = true
    listFolders(place, dir).then(
      (folders) => {
        if (current) setListing({ place, dir, folders, error: null })
      },
      (error: unknown) => {
        if (current) setListing({ place, dir, folders: [], error: String(error) })
      },
    )
    return () => {
      current = false
    }
  }, [open, place, dir])

  useEffect(() => {
    if (!refocus.current) return
    rootRef.current?.querySelector("input")?.focus()
    refocus.current = false
  }, [generation])

  const shown = listing?.place === place && listing.dir === dir ? listing : null
  const recent: Entry[] =
    query === "" && dir !== null && dir === root
      ? recentDirs(place).map((path, index) => ({ key: `recent-${String(index)}`, path, name: withTilde(path, home) }))
      : []
  const folders: Entry[] =
    shown === null || dir === null
      ? []
      : shown.folders
          .filter((name) => !name.startsWith(".") || needle.startsWith("."))
          .filter((name) => (typed === null ? name.toLowerCase().includes(needle) : name.toLowerCase().startsWith(needle)))
          .slice(0, MAX_SUGGESTIONS)
          .map((name, index) => ({ key: `folder-${String(index)}`, path: childOf(dir, name), name }))
  const entries = new Map([...recent, ...folders].map((entry) => [entry.key, entry]))

  const choose = (path: string) => {
    onValueChange(path)
    setOpen(false)
  }
  const browse = (path: string) => {
    setBase(path)
    setQuery("")
    refocus.current = rootRef.current?.contains(document.activeElement) ?? false
    setGeneration((count) => count + 1)
  }
  const up = () => {
    if (dir !== null && dir !== "/") browse(parentOf(dir))
  }
  const highlighted = (input: HTMLInputElement): Entry | undefined => {
    const active = input.getAttribute("aria-activedescendant")
    if (active !== null) return entries.get(active.slice(`${inputId}-option-`.length))
    return folders[0]
  }

  const option = (entry: Entry, canOpen: boolean): ComboboxOption => ({
    value: entry.key,
    label: entry.name,
    icon: <Icon data-path={entry.path} name="folder" size="500" />,
    trailing: canOpen ? (
      <IconButton
        icon="chevron_right"
        label={`Open ${entry.name}`}
        size="compact"
        tabIndex={-1}
        tooltip={false}
        variant="tertiary"
        onClick={(event) => {
          event.stopPropagation()
          browse(entry.path)
        }}
      />
    ) : undefined,
  })

  const groups: ComboboxOptionGroup[] = [
    {
      label: dir === null ? "Loading…" : withTilde(dir, home),
      options: [
        {
          value: "current",
          label: "Use this folder",
          disabled: dir === null,
          trailing: (
            <IconButton
              disabled={dir === null || dir === "/"}
              icon="arrow_upward"
              label="Parent folder"
              size="compact"
              tabIndex={-1}
              tooltip={false}
              variant="tertiary"
              onClick={(event) => {
                event.stopPropagation()
                up()
              }}
            />
          ),
        },
        ...(entries.size === 0
          ? [{ value: "status", label: shown === null ? "Loading…" : (shown.error ?? "No folders."), disabled: true }]
          : []),
      ],
    },
    { label: "Recent", options: recent.map((entry) => option(entry, false)) },
    { label: "Folders", options: folders.map((entry) => option(entry, true)) },
  ]

  return (
    <Combobox
      key={generation}
      ref={rootRef}
      manualFiltering
      aria-label="Folder"
      data-directory={value}
      groups={groups}
      id={inputId}
      options={[]}
      placeholder={open ? "Search folders…" : value === "" ? emptyLabel : withTilde(value, home)}
      value=""
      onBlur={(event) => {
        if (refocus.current || event.currentTarget.contains(event.relatedTarget)) return
        setOpen(false)
        setQuery("")
      }}
      onFocus={() => {
        if (refocus.current || open) return
        setBase(value === "" ? null : parentOf(value))
        setQuery("")
        setOpen(true)
      }}
      onKeyDown={(event) => {
        if (!(event.target instanceof HTMLInputElement)) return
        const input = event.target
        const atEnd = input.selectionStart === query.length && input.selectionEnd === query.length
        const target = event.key === "Tab" || (event.key === "ArrowRight" && atEnd) ? highlighted(input) : undefined
        if (target !== undefined) {
          event.preventDefault()
          browse(target.path)
        } else if (event.key === "Enter" && !event.defaultPrevented) {
          event.preventDefault()
          const picked = query === "" ? dir : (highlighted(input)?.path ?? null)
          if (picked !== null) choose(picked)
        } else if ((event.key === "Backspace" || event.key === "ArrowLeft") && query === "") {
          event.preventDefault()
          up()
        } else if (event.key === "Escape") {
          setQuery("")
          setOpen(false)
        }
      }}
      onSearchChange={(next) => {
        setQuery(next)
        setOpen(true)
      }}
      onValueChange={(picked) => {
        if (picked === "current") {
          if (dir !== null) choose(dir)
          return
        }
        const entry = typeof picked === "string" ? entries.get(picked) : undefined
        if (entry !== undefined) choose(entry.path)
      }}
    />
  )
}
