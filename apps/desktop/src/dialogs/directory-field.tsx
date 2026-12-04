import { useEffect, useRef, useState } from "react"

import { ArrowUpIcon } from "@/components/animate-ui/icons/arrow-up"
import { ChevronRightIcon } from "@/components/animate-ui/icons/chevron-right"
import { ChevronUpDownIcon } from "@/components/animate-ui/icons/chevron-up-down"
import { FolderIcon } from "@/components/animate-ui/icons/folder"
import { SearchIcon } from "@/components/animate-ui/icons/search"
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxItem,
  ComboboxList,
  ComboboxSearch,
  ComboboxTrigger,
} from "@/components/ui/combobox"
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

function keepFocus(event: React.MouseEvent) {
  event.preventDefault()
}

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
  const anchor = useRef<HTMLDivElement>(null)
  const highlighted = useRef<Entry | undefined>(undefined)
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

  const shown = listing?.place === place && listing.dir === dir ? listing : null
  const recent: Entry[] =
    query === "" && dir !== null && dir === root
      ? recentDirs(place).map((path) => ({ key: `recent:${path}`, path, name: withTilde(path, home) }))
      : []
  const folders: Entry[] =
    shown === null || dir === null
      ? []
      : shown.folders
          .filter((name) => !name.startsWith(".") || needle.startsWith("."))
          .filter((name) => (typed === null ? name.toLowerCase().includes(needle) : name.toLowerCase().startsWith(needle)))
          .slice(0, MAX_SUGGESTIONS)
          .map((name) => ({ key: childOf(dir, name), path: childOf(dir, name), name }))

  const choose = (path: string) => {
    onValueChange(path)
    setOpen(false)
  }
  const browse = (path: string) => {
    setBase(path)
    setQuery("")
  }
  const up = () => {
    if (dir !== null && dir !== "/") browse(parentOf(dir))
  }

  const row = (entry: Entry, canOpen: boolean) => (
    <ComboboxItem key={entry.key} className="h-8" data-path={entry.path} value={entry}>
      <FolderIcon className="shrink-0 text-muted-foreground" size={14} />
      <span className="min-w-0 flex-1 truncate">{entry.name}</span>
      {canOpen ? (
        <button
          aria-label={`Open ${entry.name}`}
          className="flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-background/60 hover:text-foreground"
          tabIndex={-1}
          type="button"
          onClick={(event) => {
            event.stopPropagation()
            browse(entry.path)
          }}
          onMouseDown={keepFocus}
        >
          <ChevronRightIcon size={14} />
        </button>
      ) : null}
    </ComboboxItem>
  )

  return (
    <Combobox<Entry>
      autoHighlight
      filter={null}
      inputValue={query}
      items={[...recent, ...folders]}
      itemToStringLabel={(entry) => entry.name}
      open={open}
      value={null}
      onInputValueChange={(next, details) => {
        if (details.reason === "input-change") setQuery(next)
      }}
      onItemHighlighted={(entry) => {
        highlighted.current = entry
      }}
      onOpenChange={(next) => {
        if (next) {
          setBase(value === "" ? null : parentOf(value))
          setQuery("")
        }
        setOpen(next)
      }}
      onValueChange={(entry) => {
        if (entry !== null) choose(entry.path)
      }}
    >
      <div ref={anchor}>
        <ComboboxTrigger data-directory={value}>
          <FolderIcon className="shrink-0 text-muted-foreground" size={15} />
          <span className="min-w-0 flex-1 truncate">{value === "" ? emptyLabel : withTilde(value, home)}</span>
          <ChevronUpDownIcon className="shrink-0 text-muted-foreground" size={14} />
        </ComboboxTrigger>
      </div>
      <ComboboxContent anchor={anchor}>
        <div className="flex items-center gap-2 border-b px-3">
          <SearchIcon className="shrink-0 text-muted-foreground" size={14} />
          <ComboboxSearch
            autoComplete="off"
            placeholder="Search folders…"
            spellCheck={false}
            onKeyDown={(event) => {
              const input = event.currentTarget
              const atEnd = input.selectionStart === query.length && input.selectionEnd === query.length
              const target = highlighted.current
              if ((event.key === "Tab" || (event.key === "ArrowRight" && atEnd)) && target !== undefined) {
                event.preventDefault()
                browse(target.path)
              } else if ((event.key === "Backspace" || event.key === "ArrowLeft") && query === "") {
                event.preventDefault()
                up()
              }
            }}
          />
        </div>
        <div className="flex h-8 items-center gap-1 border-b pr-1 pl-2 text-[12px] text-muted-foreground">
          <button
            aria-label="Parent folder"
            className="flex size-6 shrink-0 items-center justify-center rounded transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40"
            disabled={dir === null || dir === "/"}
            tabIndex={-1}
            type="button"
            onClick={up}
            onMouseDown={keepFocus}
          >
            <ArrowUpIcon size={14} />
          </button>
          <span className="min-w-0 flex-1 truncate" data-slot="directory-current">
            {dir === null ? "Loading…" : withTilde(dir, home)}
          </span>
          <button
            className="shrink-0 rounded px-2 py-1 transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40"
            disabled={dir === null}
            tabIndex={-1}
            type="button"
            onClick={() => {
              if (dir !== null) choose(dir)
            }}
            onMouseDown={keepFocus}
          >
            Use this folder
          </button>
        </div>
        <ComboboxEmpty>{shown === null ? "Loading…" : (shown.error ?? "No folders.")}</ComboboxEmpty>
        <ComboboxList className="max-h-64">
          {recent.length > 0 ? <div className="px-2 pt-1.5 pb-1 text-[11px] text-muted-foreground">Recent</div> : null}
          {recent.map((entry) => row(entry, false))}
          {recent.length > 0 && folders.length > 0 ? (
            <div className="px-2 pt-2 pb-1 text-[11px] text-muted-foreground">Folders</div>
          ) : null}
          {folders.map((entry) => row(entry, true))}
        </ComboboxList>
      </ComboboxContent>
    </Combobox>
  )
}
