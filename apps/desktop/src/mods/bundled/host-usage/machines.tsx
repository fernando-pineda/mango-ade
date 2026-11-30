import { useEffect, useState } from "react"

import { CircuitBoardIcon } from "@/components/animate-ui/icons/circuit-board"
import { Disc3Icon } from "@/components/animate-ui/icons/disc-3"
import { GlobeIcon } from "@/components/animate-ui/icons/globe"
import { HouseIcon } from "@/components/animate-ui/icons/house"
import { LayersIcon } from "@/components/animate-ui/icons/layers"
import { Detail } from "@/components/detail"
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card"
import type { HostDetails, HostStats, PlaceSnapshot } from "@/lib/ipc"
import { placeAddress, placeDot, placeText } from "@/lib/place-status"
import { cn } from "@/lib/utils"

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

function Value({ icon, label, percent, load }: { icon: React.ReactNode; label: string; percent: number; load: number }) {
  return (
    <span aria-label={label} className="flex items-center gap-1" data-level={load >= HOT ? "hot" : load >= WARM ? "warm" : "calm"}>
      {icon}
      <span
        className={cn(
          "transition-colors duration-300",
          load >= HOT ? "text-destructive" : load >= WARM ? "text-amber-400" : "text-foreground",
        )}
      >
        {percent}%
      </span>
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
  return (
    <div className="flex flex-col gap-2 text-[12px]" data-machine-card={snapshot.place}>
      <div className="flex items-center justify-between gap-2">
        <span className="truncate font-medium">{details?.hostname ?? snapshot.label}</span>
        <span className="flex items-center gap-1.5 text-muted-foreground">
          <span className={cn("size-1.5 rounded-full", placeDot(snapshot))} />
          {placeText(snapshot)}
        </span>
      </div>
      {card?.error ? <p className="text-destructive">{card.error}</p> : null}
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
        {details ? (
          <>
            <Detail label="OS" value={details.os} />
            <Detail label="Uptime" value={uptime(details.uptimeSecs)} />
            <Detail
              label="Cores"
              value={`${String(details.cores)} · load ${details.load.map((load) => load.toFixed(2)).join(" ")}`}
            />
            <Detail label="RAM" value={`${gib(details.ramUsed)} / ${gib(details.ramTotal)}`} />
            <Detail label="Disk" value={`${gib(details.diskUsed)} / ${gib(details.diskTotal)}`} />
          </>
        ) : null}
        {version ? <Detail label="Daemon" value={version} /> : null}
        {card ? <Detail label="Address" value={card.address} /> : null}
      </dl>
    </div>
  )
}

function MachineRow({ snapshot, mango }: { snapshot: PlaceSnapshot; mango: ModApi }) {
  const stats = useHostStats(snapshot, mango)
  const [open, setOpen] = useState(false)
  const card = useCard(snapshot, open, mango)
  const MachineIcon = snapshot.place === "local" ? HouseIcon : GlobeIcon
  return (
    <HoverCard open={open} onOpenChange={setOpen}>
      <HoverCardTrigger
        render={<div />}
        className="flex h-7 cursor-default items-center gap-2 rounded-md px-2 text-[11px] text-muted-foreground tabular-nums transition-colors duration-100 hover:bg-accent/60"
        data-place={snapshot.place}
        data-status={snapshot.status.kind}
      >
        <span className="relative flex shrink-0 text-muted-foreground">
          <MachineIcon size={14} />
          <span
            className={cn("absolute -right-0.5 -bottom-0.5 size-1.5 rounded-full ring-2 ring-sidebar", placeDot(snapshot))}
          />
        </span>
        <span className="min-w-0 truncate text-foreground">{snapshot.label}</span>
        <span className="ml-auto flex items-center gap-1.5" data-host-stats={stats ? "" : undefined}>
          {stats ? (
            <>
              <Value
                icon={<CircuitBoardIcon size={12} />}
                label="CPU"
                load={stats.cpuPercent / 100}
                percent={stats.cpuPercent}
              />
              <span>·</span>
              <Value icon={<LayersIcon size={12} />} label="RAM" load={stats.ramPercent / 100} percent={stats.ramPercent} />
              <span>·</span>
              <Value icon={<Disc3Icon size={12} />} label="Disk" load={stats.diskPercent / 100} percent={stats.diskPercent} />
            </>
          ) : (
            placeText(snapshot)
          )}
        </span>
      </HoverCardTrigger>
      <HoverCardContent>
        <MachineCard card={card} snapshot={snapshot} />
      </HoverCardContent>
    </HoverCard>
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
