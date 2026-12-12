import { RiAddLine, RiPencilLine, RiPuzzle2Line, RiSearchLine } from "@remixicon/react"
import { useEffect, useMemo, useState, type ReactNode } from "react"

import { onCustomComponentsChanged, type CustomComponent } from "@/bots/ipc"
import { botsStore } from "@/bots/store"
import { Chip } from "@/components/base/badges/chip"
import { Button } from "@/components/base/buttons/button"
import { Input } from "@/components/base/input/input"
import { SegmentedControl, SegmentedControlItem } from "@/components/base/segmented-control/segmented-control"
import { Switch } from "@/components/base/switch/switch"
import { PlaceSwitch } from "@/components/place-switch"
import { ConfirmDialog } from "@/dialogs/confirm-dialog"
import type { PlaceId, PlaceSnapshot } from "@/lib/ipc"

import { CustomComponentEditor } from "./custom-component-editor"
import { customComponentsStore, enableCustomComponent, loadCustomComponents, removeCustomComponent, storeCustomComponent } from "./custom-components-store"
import { SettingsGroup, SettingsRow } from "./settings-row"

type Filter = "all" | "agents" | "owner"

const FILTERS: readonly { id: Filter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "agents", label: "By agents" },
  { id: "owner", label: "By you" },
]

type Editing = { component: CustomComponent | null } | null

function useCreator(place: PlaceId) {
  const bots = botsStore.use((current) => current.get(place)?.bots)
  return (component: CustomComponent) => {
    if (component.createdByBot === null) return "Created by you"
    const bot = bots?.find((listed) => listed.bot.id === component.createdByBot)
    return `Created by ${bot?.bot.spec.name ?? `agent ${String(component.createdByBot)}`}`
  }
}

function matches(component: CustomComponent, query: string, filter: Filter): boolean {
  if (filter === "agents" && component.createdByBot === null) return false
  if (filter === "owner" && component.createdByBot !== null) return false
  const needle = query.trim().toLowerCase()
  return needle === "" || [component.name, component.slug, component.description].some((text) => text.toLowerCase().includes(needle))
}

export default function CustomComponentsPanel({ places }: { places: readonly PlaceSnapshot[] }) {
  const [chosen, setChosen] = useState<PlaceId | null>(null)
  const place = (places.find((snapshot) => snapshot.place === chosen) ?? places[0])?.place
  return place === undefined ? (
    <SettingsGroup title="Custom components">
      <SettingsRow icon={<RiPuzzle2Line size={16} />} title="No machine is connected" />
    </SettingsGroup>
  ) : (
    <PlacePanel key={place} place={place} placePicker={places.length > 1 ? <PlaceSwitch places={places} value={place} onValueChange={setChosen} /> : null} />
  )
}

function PlacePanel({ place, placePicker }: { place: PlaceId; placePicker: ReactNode }) {
  const state = customComponentsStore.use((current) => current.get(place))
  const [query, setQuery] = useState("")
  const [filter, setFilter] = useState<Filter>("all")
  const [editing, setEditing] = useState<Editing>(null)
  const [deleting, setDeleting] = useState<{ component: CustomComponent; open: boolean } | null>(null)
  const [toggleError, setToggleError] = useState<string | null>(null)
  const creator = useCreator(place)

  useEffect(() => {
    void loadCustomComponents(place)
    const stop = onCustomComponentsChanged((changed) => {
      if (changed === place) void loadCustomComponents(place)
    })
    return () => {
      void stop.then((unlisten) => {
        unlisten()
      })
    }
  }, [place])

  const deleteFrom = (component: CustomComponent) => () => {
    setDeleting({ component, open: true })
    setEditing(null)
  }
  const components = state?.components ?? null
  const shown = useMemo(() => (components ?? []).filter((component) => matches(component, query, filter)), [components, query, filter])

  return (
    <div className="flex min-w-0 flex-col" data-custom-components={place}>
      <div className="mb-3 flex min-w-0 flex-wrap items-center gap-2">
        {placePicker}
        <Input
          aria-label="Search custom components"
          className="min-w-40 flex-1"
          leadingIcon={RiSearchLine}
          placeholder="Search components"
          size="small"
          value={query}
          onChange={setQuery}
        />
        <SegmentedControl
          aria-label="Created by"
          selectedKeys={[filter]}
          onSelectionChange={(keys) => {
            const picked = FILTERS.find((choice) => keys.has(choice.id))
            if (picked) setFilter(picked.id)
          }}
        >
          {FILTERS.map((choice) => (
            <SegmentedControlItem key={choice.id} id={choice.id}>
              {choice.label}
            </SegmentedControlItem>
          ))}
        </SegmentedControl>
        <Button leadingIcon={RiAddLine} size="small" onClick={() => { setEditing({ component: null }) }}>
          New
        </Button>
      </div>
      {state?.error != null && components !== null ? (
        <p className="mb-3 px-3 text-body-2-regular break-words text-text-destructive" role="alert">
          {state.error}
        </p>
      ) : null}
      <SettingsGroup data-custom-components-list="" title="Custom components">
        {state?.error != null && components === null ? (
          <SettingsRow detail={<span className="text-text-destructive" role="alert">{state.error}</span>} icon={<RiPuzzle2Line size={16} />} title="Could not load custom components" />
        ) : components === null ? (
          <SettingsRow icon={<RiPuzzle2Line size={16} />} title="Loading…" />
        ) : shown.length === 0 ? (
          <SettingsRow
            detail={components.length === 0 ? "Agents save one when the same card repeats, or create your own." : "Nothing matches the search."}
            icon={<RiPuzzle2Line size={16} />}
            title={components.length === 0 ? "No custom components yet" : "No match"}
          />
        ) : (
          shown.map((component) => (
            <SettingsRow
              key={component.slug}
              data-custom-component={component.slug}
              detail={
                <span className="flex min-w-0 flex-col gap-1">
                  {component.description === "" ? null : <span>{component.description}</span>}
                  <span className="flex min-w-0 flex-wrap items-center gap-1.5 text-caption-1-regular text-text-tertiary">
                    <Chip color="neutral" variant="caption">
                      {component.slug}
                    </Chip>
                    {creator(component)}
                  </span>
                </span>
              }
              icon={<RiPuzzle2Line size={16} />}
              title={component.name}
            >
              <Switch
                aria-label={`${component.name} enabled`}
                isSelected={component.enabled}
                size="sm"
                onChange={(enabled) => {
                  setToggleError(null)
                  enableCustomComponent(place, component.slug, enabled).catch((failure: unknown) => {
                    setToggleError(String(failure))
                  })
                }}
              />
              <Button aria-label={`Edit ${component.name}`} iconOnly leadingIcon={RiPencilLine} size="small" variant="secondary" onClick={() => { setEditing({ component }) }} />
            </SettingsRow>
          ))
        )}
      </SettingsGroup>
      {toggleError === null ? null : (
        <p className="-mt-4 mb-4 px-3 text-body-2-regular text-text-destructive" role="alert">
          {toggleError}
        </p>
      )}
      {editing === null ? null : (
        <CustomComponentEditor
          component={editing.component}
          creator={editing.component === null ? "" : creator(editing.component)}
          taken={(components ?? []).map((component) => component.slug)}
          onClose={() => { setEditing(null) }}
          onDelete={editing.component === null ? null : deleteFrom(editing.component)}
          onSave={async (spec) => {
            await storeCustomComponent(place, spec, editing.component?.updatedAtMs ?? null)
            setEditing(null)
          }}
        />
      )}
      <ConfirmDialog
        confirmation={
          deleting === null
            ? null
            : {
                title: `Delete ${deleting.component.name}?`,
                detail: "Agents can no longer render it. Cards already in chats keep showing.",
                action: "Delete",
                run: () => removeCustomComponent(place, deleting.component.slug),
              }
        }
        open={deleting?.open === true}
        onOpenChange={(open) => {
          if (!open) setDeleting((current) => (current === null ? null : { ...current, open: false }))
        }}
      />
    </div>
  )
}
