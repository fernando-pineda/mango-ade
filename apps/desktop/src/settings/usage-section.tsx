import { useEffect, useState, type ReactNode } from "react"

import { GaugeIcon } from "@/components/animate-ui/icons/gauge"
import { LoaderIcon } from "@/components/animate-ui/icons/loader"
import { RefreshCwIcon } from "@/components/animate-ui/icons/refresh-cw"
import { PlaceSwitch } from "@/components/place-switch"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { saveUsageCommand, saveUsageShown, type PlaceId } from "@/lib/ipc"
import { isConnected } from "@/lib/place-status"
import { report } from "@/lib/report"
import { cn } from "@/lib/utils"
import { forgetReading, readingsStore, type Reading } from "@/mods/bundled/subscription-usage/footer"
import { KINDS, type Kind } from "@/mods/bundled/subscription-usage/providers"
import { checkAgain, setupStore, statusOf, type UsageSettings } from "@/mods/bundled/subscription-usage/setup"
import { modsStore } from "@/mods/store"
import { placesStore } from "@/state/places"
import { vaultRequestStore, viewStore } from "@/state/view"

import { SectionTitle } from "./section"
import { SettingsGroup, SettingsRow } from "./settings-row"

type Line = { text: string; tone: "muted" | "error" }

const MISTRAL_HINT = 'The Mistral API exposes no spend totals. Add a command below named mistral. It prints {"spend": {"today", "week", "month"}} in USD.'

function firstLine(text: string): string {
  return text.split("\n")[0] ?? ""
}

function useLabels(): (place: PlaceId) => string {
  const places = placesStore.use((state) => state.places)
  return (place) => places.find((snapshot) => snapshot.place === place)?.label ?? place
}

function shownLine(hidden: boolean, place: PlaceId, reading: Reading | undefined, label: (place: PlaceId) => string): Line {
  if (hidden) return { text: "Off", tone: "muted" }
  if (reading?.error) return { text: `Failed: ${firstLine(reading.error)}`, tone: "error" }
  return { text: `Showing from ${label(place)}`, tone: "muted" }
}

function Status({ line, children }: { line: Line; children?: ReactNode }) {
  return (
    <span className="flex flex-col gap-0.5">
      <span className={cn(line.tone === "error" ? "text-destructive" : "text-muted-foreground")}>{line.text}</span>
      {children}
    </span>
  )
}

function useShownSwitch() {
  const [error, setError] = useState<string | null>(null)
  const toggle = (id: string, shown: boolean) => {
    saveUsageShown(id, shown).then(
      () => {
        setError(null)
      },
      (failure: unknown) => {
        setError(String(failure))
      },
    )
  }
  return { error, toggle }
}

function ShownSwitch({ id, name, settings, disabled, toggle }: { id: string; name: string; settings: UsageSettings; disabled?: boolean; toggle: (id: string, shown: boolean) => void }) {
  return (
    <Switch
      aria-label={`Show ${name}`}
      checked={!disabled && !settings.hidden.includes(id)}
      disabled={disabled}
      onCheckedChange={(checked) => {
        toggle(id, checked)
      }}
    />
  )
}

function KnownRow({ id, kind, toggle }: { id: string; kind: Kind; toggle: (id: string, shown: boolean) => void }) {
  const { scans, checking, sources, settings } = setupStore.use((state) => state)
  const reading = readingsStore.use((readings) => readings.get(id))
  const label = useLabels()
  const Icon = kind.icon
  const row = (line: Line, control: ReactNode, extra?: ReactNode) => (
    <SettingsRow data-usage-row={id} detail={<Status line={line}>{extra}</Status>} icon={<Icon size={16} />} title={kind.name}>
      {control}
    </SettingsRow>
  )
  const configured = settings.written.find((entry) => entry.id === id) ?? settings.commands[id]
  if (configured !== undefined) {
    return row(shownLine(settings.hidden.includes(id), sources.get(id) ?? configured.place, reading, label),
      <span className="flex items-center gap-3">
        {Object.hasOwn(settings.commands, id) && !settings.written.some((entry) => entry.id === id) ? <RemoveCommand id={id} /> : null}
        <ShownSwitch id={id} name={kind.name} settings={settings} toggle={toggle} />
      </span>,
    )
  }
  if (kind.standard === undefined) {
    return row({ text: "Needs a command", tone: "muted" }, <ShownSwitch disabled id={id} name={kind.name} settings={settings} toggle={toggle} />, <span className="text-muted-foreground">{MISTRAL_HINT}</span>)
  }
  const status = statusOf(kind.standard, scans)
  const off = <ShownSwitch disabled id={id} name={kind.name} settings={settings} toggle={toggle} />
  switch (status.kind) {
    case "unchecked":
      return row({ text: checking.size > 0 ? "Checking…" : "No connected place to check", tone: "muted" }, off)
    case "missing":
      return row({ text: `${status.programs.join(" and ")} is not installed on ${status.places.map(label).join(" or ")}`, tone: "muted" }, off)
    case "vault":
      return row(
        { text: `add the vault entry ${status.entry} on ${label(status.place)}`, tone: "muted" },
        <Button
          data-usage-vault={status.entry}
          size="sm"
          type="button"
          variant="outline"
          onClick={() => {
            vaultRequestStore.set({ place: status.place, name: status.entry })
            viewStore.set("vault")
          }}
        >
          Open Vault
        </Button>,
      )
    case "ready": {
      const line = shownLine(settings.hidden.includes(id), sources.get(id) ?? status.places[0], reading, label)
      return row(line, <ShownSwitch id={id} name={kind.name} settings={settings} toggle={toggle} />)
    }
  }
}

function RemoveCommand({ id }: { id: string }) {
  return (
    <Button
      size="sm"
      type="button"
      variant="destructive"
      onClick={() => {
        forgetReading(id)
        saveUsageCommand(id, null).catch(report)
      }}
    >
      Remove
    </Button>
  )
}

function CustomRow({ id, name, place, removable, toggle }: { id: string; name: string; place: PlaceId; removable: boolean; toggle: (id: string, shown: boolean) => void }) {
  const settings = setupStore.use((state) => state.settings)
  const source = setupStore.use((state) => state.sources.get(id))
  const reading = readingsStore.use((readings) => readings.get(id))
  const label = useLabels()
  const line = shownLine(settings.hidden.includes(id), source ?? place, reading, label)
  return (
    <SettingsRow data-usage-row={id} detail={<Status line={line} />} icon={<GaugeIcon size={16} />} title={name}>
      <span className="flex items-center gap-3">
        {removable ? <RemoveCommand id={id} /> : null}
        <ShownSwitch id={id} name={name} settings={settings} toggle={toggle} />
      </span>
    </SettingsRow>
  )
}

function nameProblem(name: string, settings: UsageSettings): string | null {
  const trimmed = name.trim()
  if (trimmed === "") return null
  if (Object.hasOwn(KINDS, trimmed) && KINDS[trimmed]?.standard !== undefined) return `${trimmed} already has a built-in command`
  if (Object.hasOwn(settings.commands, trimmed) || settings.written.some((entry) => entry.id === trimmed)) return `${trimmed} already exists`
  return null
}

function AddCommandRow() {
  const settings = setupStore.use((state) => state.settings)
  const places = placesStore.use((state) => state.places)
  const [name, setName] = useState("")
  const [chosen, setChosen] = useState<PlaceId | null>(null)
  const place = chosen ?? places.find(isConnected)?.place ?? places[0]?.place ?? "local"
  const [command, setCommand] = useState("")
  const [error, setError] = useState<string | null>(null)
  const problem = nameProblem(name, settings)
  const ready = name.trim() !== "" && command.trim() !== "" && problem === null
  return (
    <SettingsRow
      data-usage-add=""
      detail={<span className={cn(problem ?? error ? "text-destructive" : "text-muted-foreground")}>{problem ?? error ?? 'One shell line that prints {"items": [{"label", "text", "percent", "detail"}]}.'}</span>}
      footer={
        <form
          className="flex w-full flex-wrap items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault()
            if (!ready) return
            saveUsageCommand(name.trim(), { place, command: command.trim() }).then(
              () => {
                setName("")
                setCommand("")
                setError(null)
              },
              (failure: unknown) => {
                setError(String(failure))
              },
            )
          }}
        >
          <Input aria-label="Name" className="w-28 shrink-0" name="usage-name" placeholder="Name" value={name} onChange={(event) => { setName(event.target.value) }} />
          <PlaceSwitch places={places} value={place} onValueChange={setChosen} />
          <Input aria-label="Command" className="min-w-48 flex-1" name="usage-command" placeholder="my-usage --json" spellCheck={false} value={command} onChange={(event) => { setCommand(event.target.value) }} />
          <Button disabled={!ready} type="submit">
            Add
          </Button>
        </form>
      }
      icon={<GaugeIcon size={16} />}
      title="Add a command"
    />
  )
}

export function UsageSection() {
  const settings = setupStore.use((state) => state.settings)
  const scans = setupStore.use((state) => state.scans)
  const checking = setupStore.use((state) => state.checking.size > 0)
  const modError = modsStore.use((state) => state.mods.find((mod) => mod.name === "subscription-usage")?.error ?? null)
  const label = useLabels()
  const { error, toggle } = useShownSwitch()
  useEffect(() => {
    void checkAgain()
  }, [])
  const unchecked = [...scans].flatMap(([place, scan]) => ("error" in scan ? [`${label(place)} could not be checked: ${firstLine(scan.error)}`] : []))
  const custom = [
    ...settings.written.filter((entry) => !Object.hasOwn(KINDS, entry.id)).map((entry) => ({ id: entry.id, name: entry.name ?? entry.id, place: entry.place, removable: false })),
    ...Object.entries(settings.commands)
      .filter(([id]) => !Object.hasOwn(KINDS, id) && !settings.written.some((entry) => entry.id === id))
      .map(([id, command]) => ({ id, name: id, place: command.place, removable: true })),
  ]
  return (
    <div className="max-w-2xl" data-usage-section="">
      <SectionTitle detail="Subscription usage shown in the footer. Providers found on a machine show without setup." title="Usage" />
      {[modError, error].flatMap((problem) => (problem === null ? [] : [<p key={problem} className="mb-4 break-words text-destructive">{problem}</p>]))}
      <SettingsGroup title="Machines">
        <SettingsRow
          detail={
            unchecked.length > 0 ? (
              <span className="text-destructive">{unchecked.join(" ")}</span>
            ) : (
              "Looks for the programs and vault entries on each connected machine."
            )
          }
          icon={<RefreshCwIcon size={16} />}
          title="Check again"
        >
          <Button
            aria-busy={checking || undefined}
            disabled={checking}
            size="sm"
            type="button"
            onClick={() => {
              readingsStore.set(new Map())
              void checkAgain()
            }}
          >
            {checking ? <LoaderIcon animate loop size={13} /> : null}
            {checking ? "Checking…" : "Check again"}
          </Button>
        </SettingsRow>
      </SettingsGroup>
      <SettingsGroup title="Providers">
        {Object.entries(KINDS).map(([id, kind]) => (
          <KnownRow key={id} id={id} kind={kind} toggle={toggle} />
        ))}
      </SettingsGroup>
      <SettingsGroup title="Custom commands">
        {custom.map((entry) => (
          <CustomRow key={entry.id} {...entry} toggle={toggle} />
        ))}
        <AddCommandRow />
      </SettingsGroup>
    </div>
  )
}
