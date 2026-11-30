import { useEffect, useState } from "react"

import { Detail } from "@/components/detail"
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card"
import { report } from "@/lib/report"
import { cn } from "@/lib/utils"

import type { UsageItem, UsageProvider } from "../../api"

const EVERY_MS = 5 * 60_000
const TICK_MS = 15_000
const WARM = 70
const HOT = 90

export type Reading = { items: UsageItem[]; error: null; at: number } | { items: null; error: string; at: number }

export function useReadings(providers: readonly UsageProvider[]): ReadonlyMap<string, Reading> {
  const [readings, setReadings] = useState<ReadonlyMap<string, Reading>>(new Map())
  useEffect(() => {
    let live = true
    const due = new Map<string, number>()
    const tick = () => {
      if (document.hidden) return
      const now = Date.now()
      for (const provider of providers) {
        if ((due.get(provider.id) ?? 0) > now) continue
        due.set(provider.id, now + EVERY_MS)
        provider
          .read()
          .then(
            (items): Reading => ({ items, error: null, at: Date.now() }),
            (error: unknown): Reading => ({ items: null, error: error instanceof Error ? error.message : String(error), at: Date.now() }),
          )
          .then((reading) => {
            if (live) setReadings((current) => new Map(current).set(provider.id, reading))
          })
          .catch(report)
      }
    }
    tick()
    const timer = setInterval(tick, TICK_MS)
    document.addEventListener("visibilitychange", tick)
    return () => {
      live = false
      clearInterval(timer)
      document.removeEventListener("visibilitychange", tick)
    }
  }, [providers])
  return readings
}

function Value({ item }: { item: UsageItem }) {
  const percent = item.percent
  return (
    <span className="flex items-center gap-1 whitespace-nowrap">
      <span className="text-muted-foreground">{item.label}</span>
      <span
        className={cn(
          "transition-colors duration-300",
          percent === undefined || percent < WARM ? "text-foreground" : percent < HOT ? "text-amber-400" : "text-destructive",
        )}
      >
        {item.text}
      </span>
    </span>
  )
}

function ProviderCard({ provider, reading }: { provider: UsageProvider; reading: Reading | undefined }) {
  return (
    <div className="flex flex-col gap-2 text-[12px]" data-usage-card={provider.id}>
      <span className="font-medium">{provider.name}</span>
      {reading?.error ? <p className="text-destructive">{reading.error}</p> : null}
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
        {reading?.items?.map((item) => <Detail key={item.label} label={item.detail ?? item.label} value={item.text} />)}
        {reading ? <Detail label="Updated" value={new Date(reading.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} /> : null}
      </dl>
      {reading ? null : <p className="text-muted-foreground">Reading…</p>}
    </div>
  )
}

function ProviderUsage({ provider, reading }: { provider: UsageProvider; reading: Reading | undefined }) {
  const Icon = provider.icon
  return (
    <HoverCard>
      <HoverCardTrigger
        render={<div />}
        aria-label={provider.name}
        className="flex h-full cursor-default items-center gap-2 rounded-md px-1.5 transition-colors duration-100 hover:bg-accent/60"
        data-provider={provider.id}
        data-state={reading === undefined ? "reading" : reading.error === null ? "ok" : "error"}
      >
        <span className={cn("flex shrink-0", reading?.error ? "text-muted-foreground/60" : "text-foreground")}>
          <Icon size={13} />
        </span>
        {reading === undefined ? <span className="text-muted-foreground">…</span> : null}
        {reading?.error ? <span className="text-destructive">!</span> : null}
        {reading?.items?.map((item) => <Value key={item.label} item={item} />)}
      </HoverCardTrigger>
      <HoverCardContent side="top">
        <ProviderCard provider={provider} reading={reading} />
      </HoverCardContent>
    </HoverCard>
  )
}

export function UsageBar({ providers, readings }: { providers: readonly UsageProvider[]; readings: ReadonlyMap<string, Reading> }) {
  return (
    <div className="flex h-full min-w-0 items-center justify-end gap-1 overflow-hidden" data-usage-bar="">
      {providers.map((provider, index) => (
        <div key={provider.id} className="flex h-full items-center gap-1">
          {index > 0 ? <span className="text-muted-foreground/50">·</span> : null}
          <ProviderUsage provider={provider} reading={readings.get(provider.id)} />
        </div>
      ))}
    </div>
  )
}

export function UsageFooter({ providers }: { providers: readonly UsageProvider[] }) {
  return <UsageBar providers={providers} readings={useReadings(providers)} />
}
