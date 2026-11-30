import { useEffect, useRef, useState } from "react"

import { Combobox, ComboboxContent, ComboboxEmpty, ComboboxInput, ComboboxItem, ComboboxList } from "@/components/ui/combobox"
import { homeDir, listFolders, type PlaceId } from "@/lib/ipc"
import { report } from "@/lib/report"
import { recentDirs } from "@/state/recent-dirs"

import { expandHome, splitTyped, upOneLevel } from "./directory-path"

const MAX_SUGGESTIONS = 100

const homes = new Map<PlaceId, Promise<string>>()

function placeHome(place: PlaceId): Promise<string> {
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

export function DirectoryField({
  place,
  value,
  home,
  onValueChange,
}: {
  place: PlaceId
  value: string
  home: string | null
  onValueChange: (value: string) => void
}) {
  const anchor = useRef<HTMLDivElement>(null)
  const highlighted = useRef<string | undefined>(undefined)
  const [listing, setListing] = useState<Listing | null>(null)
  const { parent, prefix } = splitTyped(value)
  const dir = expandHome(parent, home)

  useEffect(() => {
    if (!dir.startsWith("/")) return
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
  }, [place, dir])

  const needle = prefix.toLowerCase()
  const shown = listing?.place === place && listing.dir === dir ? listing : null
  const folders = shown?.folders ?? []
  const items =
    value === ""
      ? recentDirs(place)
      : folders
          .filter((name) => name.toLowerCase().startsWith(needle))
          .slice(0, MAX_SUGGESTIONS)
          .map((name) => `${parent}${name}/`)

  const enter = (item: string | null) => {
    if (item === null) return
    onValueChange(item.endsWith("/") ? item : `${item}/`)
  }

  return (
    <Combobox<string>
      autoHighlight
      openOnInputClick
      filter={null}
      inputValue={value}
      items={items}
      value={null}
      onInputValueChange={(next, details) => {
        if (details.reason === "input-change") onValueChange(next)
      }}
      onItemHighlighted={(item) => {
        highlighted.current = item
      }}
      onValueChange={enter}
    >
      <div ref={anchor}>
        <ComboboxInput
          autoComplete="off"
          name="cwd"
          placeholder="Home directory"
          spellCheck={false}
          onKeyDown={(event) => {
            const input = event.currentTarget
            if (event.key === "Tab" && highlighted.current !== undefined) {
              event.preventDefault()
              enter(highlighted.current)
            } else if (
              event.key === "Backspace" &&
              value.length > 1 &&
              value.endsWith("/") &&
              input.selectionStart === value.length &&
              input.selectionEnd === value.length
            ) {
              event.preventDefault()
              onValueChange(upOneLevel(value))
            }
          }}
        />
      </div>
      <ComboboxContent anchor={anchor}>
        <ComboboxEmpty>{value === "" ? "No recent folders." : (shown?.error ?? "No matching folders.")}</ComboboxEmpty>
        <ComboboxList className="max-h-64">
          {items.map((item) => (
            <ComboboxItem key={item} className="h-8 font-mono text-[12px]" value={item}>
              <span className="truncate">{item}</span>
            </ComboboxItem>
          ))}
        </ComboboxList>
      </ComboboxContent>
    </Combobox>
  )
}
