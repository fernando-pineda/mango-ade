import { useEffect, useState } from "react"
import { DescriptionList, Icon, Popover, StatusDot, Text, type DescriptionListEntry } from "rift-ds"

import type { HostDetails, HostStats, PlaceSnapshot } from "@/lib/ipc"
import { PlaceIcon } from "@/components/place-icon"
import { placeAddress, placeText, placeVariant } from "@/lib/place-status"
import { ROW_HEIGHT } from "@/sidebar/metrics"

import type { ModApi } from "../../api"

const POLL_MS = 3_000
const WARM = 0.6
const HOT = 0.85
const GIB = 1024 ** 3

function useHostStats(snapshot: PlaceSnapshot, mango: ModApi): HostStats | null {
  const connected = snapshot.status.kind === "connected"
  const { place } = snapshot
  const [stats, setStats] = useState<HostStats | null>(null)
  useEffect(() => {
    if (!connected) return
    let current = true
    const load = () => {
      if (document.hidden) return
      mango.hostStats(place).then(
        (next) => {
          if (current) setStats(next)
        },
        (error: unknown) => {
          console.warn(`${place} stats unavailable`, error)
          if (current) setStats(null)
        },
      )
    }
    load()
    const timer = setInterval(load, POLL_MS)
    return () => {
      current = false
      clearInterval(timer)
    }
  }, [connected, place, mango])
  return connected ? stats : null
}

function Value({ icon, label, percent, load }: { icon: string; label: string; percent: number; load: number }) {
  return (
    <span aria-label={label} className="flex items-center gap-1" data-level={load >= HOT ? "hot" : load >= WARM ? "warm" : "calm"}>
      <Icon name={icon} size="500" tone="inherit" />
      <Text
        as="span"
        className="transition-colors duration-300"
        numeric
        tier="caption"
        tone={load >= HOT ? "error" : load >= WARM ? "warning" : "default"}
      >
        {percent}%
      </Text>
    </span>
  )
}

function gib(bytes: number): string {
  return `${(bytes / GIB).toFixed(1)} GiB`
}

function uptime(seconds: number): string {
  const days = Math.floor(seconds / 86_400)
  const hours = Math.floor((seconds % 86_400) / 3_600)
  const minutes = Math.floor((seconds % 3_600) / 60)
  return days > 0 ? `${String(days)}d ${String(hours)}h` : `${String(hours)}h ${String(minutes)}m`
}

type Card = { details: HostDetails | null; address: string; error: string | null }

function useCard(snapshot: PlaceSnapshot, open: boolean, mango: ModApi): Card | null {
  const [card, setCard] = useState<Card | null>(null)
  const connected = snapshot.status.kind === "connected"
  const { place } = snapshot
  useEffect(() => {
    if (!open) return
    let current = true
    const details = connected ? mango.hostDetails(place) : Promise.resolve(null)
    const address = mango.settings().then((settings) => placeAddress(place, settings))
    Promise.all([details, address]).then(
      ([loaded, where]) => {
        if (current) setCard({ details: loaded, address: where, error: null })
      },
      (error: unknown) => {
        if (current) setCard({ details: null, address: "", error: String(error) })
      },
    )
    return () => {
      current = false
    }
  }, [open, connected, place, mango])
  return open ? card : null
}

function MachineCard({ snapshot, card }: { snapshot: PlaceSnapshot; card: Card | null }) {
  const details = card?.details ?? null
  const version = snapshot.status.kind === "connected" ? snapshot.status.daemonVersion : null
  const items: DescriptionListEntry[] = [
    ...(details
      ? [
          { term: "OS", details: details.os },
          { term: "Uptime", details: uptime(details.uptimeSecs) },
          {
            term: "Cores",
            details: `${String(details.cores)} · load ${details.load.map((load) => load.toFixed(2)).join(" ")}`,
          },
          { term: "RAM", details: `${gib(details.ramUsed)} / ${gib(details.ramTotal)}` },
          { term: "Disk", details: `${gib(details.diskUsed)} / ${gib(details.diskTotal)}` },
        ]
      : []),
    ...(version ? [{ term: "Daemon", details: version }] : []),
    ...(card ? [{ term: "Address", details: card.address }] : []),
  ]
  return (
    <div className="flex flex-col gap-2" data-machine-card={snapshot.place}>
      <div className="flex items-center justify-between gap-2">
        <Text as="span" tier="paragraph-sm" truncate weight="emphasis">
          {details?.hostname ?? snapshot.label}
        </Text>
        <StatusDot label={placeText(snapshot)} size="xs" variant={placeVariant(snapshot)} />
      </div>
      {card?.error ? (
        <Text tier="paragraph-sm" tone="error">
          {card.error}
        </Text>
      ) : null}
      {items.length > 0 ? <DescriptionList items={items} layout="inline" size="compact" termWidth="narrow" /> : null}
    </div>
  )
}

function MachineRow({ snapshot, mango }: { snapshot: PlaceSnapshot; mango: ModApi }) {
  const stats = useHostStats(snapshot, mango)
  const [open, setOpen] = useState(false)
  const card = useCard(snapshot, open, mango)
  return (
    <Popover
      aria-label={snapshot.label}
      className="grid"
      content={<MachineCard card={card} snapshot={snapshot} />}
      open={open}
      position="right"
      trigger="hover"
      onOpenChange={setOpen}
    >
      <button
        className="flex w-full cursor-default items-center rounded-md px-2 transition-colors duration-100 hover:bg-(--color-bg-container-secondary)"
        data-place={snapshot.place}
        data-status={snapshot.status.kind}
        style={{ height: ROW_HEIGHT }}
        type="button"
      >
        <Text as="span" className="flex w-full items-center gap-2" numeric tier="caption" tone="neutral">
        <span className="relative flex shrink-0">
          <PlaceIcon place={snapshot.place} />
          <StatusDot className="absolute -right-0.5 -bottom-0.5" decorative size="xs" variant={placeVariant(snapshot)} />
        </span>
        <Text as="span" className="min-w-0" tier="caption" truncate>
          {snapshot.label}
        </Text>
        <span className="ml-auto flex items-center gap-1.5" data-host-stats={stats ? "" : undefined}>
          {stats ? (
            <>
              <Value icon="memory" label="CPU" load={stats.cpuPercent / 100} percent={stats.cpuPercent} />
              <span>·</span>
              <Value icon="layers" label="RAM" load={stats.ramPercent / 100} percent={stats.ramPercent} />
              <span>·</span>
              <Value icon="hard_drive" label="Disk" load={stats.diskPercent / 100} percent={stats.diskPercent} />
            </>
          ) : (
            placeText(snapshot)
          )}
        </span>
        </Text>
      </button>
    </Popover>
  )
}

export function Machines({ places, mango }: { places: readonly PlaceSnapshot[]; mango: ModApi }) {
  return (
    <>
      {places.map((snapshot) => (
        <MachineRow key={snapshot.place} mango={mango} snapshot={snapshot} />
      ))}
    </>
  )
}
