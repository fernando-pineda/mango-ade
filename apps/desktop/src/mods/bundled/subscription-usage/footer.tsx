import { Fragment, useEffect } from "react"

import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card"
import { report } from "@/lib/report"
import { createStore } from "@/lib/store"
import { cn } from "@/lib/utils"

import type { UsageItem, UsageProvider } from "../../api"

const EVERY_MS = 5 * 60_000
const TICK_MS = 15_000
const WARM = 70
const HOT = 90

export type Reading = { items: UsageItem[]; error: null; at: number } | { items: null; error: string; at: number }

export const readingsStore = createStore<ReadonlyMap<string, Reading>>(new Map())

const reading = new Set<string>()

export function forgetReading(id: string) {
  const readings = new Map(readingsStore.get())
  if (readings.delete(id)) readingsStore.set(readings)
}

function readDue(providers: readonly UsageProvider[]) {
  if (document.hidden) return
  const now = Date.now()
  for (const provider of providers) {
    const last = readingsStore.get().get(provider.id)
    if (reading.has(provider.id) || (last !== undefined && last.at + EVERY_MS > now)) continue
    reading.add(provider.id)
    provider
      .read()
      .then(
        (items): Reading => ({ items, error: null, at: Date.now() }),
        (error: unknown): Reading => ({ items: null, error: error instanceof Error ? error.message : String(error), at: Date.now() }),
      )
      .then((result) => {
        readingsStore.set(new Map(readingsStore.get()).set(provider.id, result))
      })
      .finally(() => reading.delete(provider.id))
      .catch(report)
  }
}

function useReadings(providers: readonly UsageProvider[]): ReadonlyMap<string, Reading> {
  useEffect(() => {
    const tick = () => {
      readDue(providers)
    }
    tick()
    const timer = setInterval(tick, TICK_MS)
    document.addEventListener("visibilitychange", tick)
    return () => {
      clearInterval(timer)
      document.removeEventListener("visibilitychange", tick)
    }
  }, [providers])
  return readingsStore.use((readings) => readings)
}

function usageColor(percent: number | undefined): string {
  if (percent === undefined || percent < WARM) return "text-foreground"
  if (percent < HOT) return "text-amber-400"
  return "text-destructive"
}

function Value({ item }: { item: UsageItem }) {
  return (
    <span className="flex items-center gap-1 whitespace-nowrap">
      <span className="text-muted-foreground">{item.label}</span>
      <span className={cn("transition-colors duration-300", usageColor(item.percent))}>{item.text}</span>
    </span>
  )
}

export function ProviderCard({ provider, reading }: { provider: UsageProvider; reading: Reading | undefined }) {
  return (
    <div className="flex flex-col gap-2 text-[12px]" data-usage-card={provider.id}>
      <span className="font-medium text-foreground">{provider.name}</span>
      {reading?.error ? <p className="text-destructive">{reading.error}</p> : null}
      {reading ? (
        <dl className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-4 gap-y-1">
          {reading.items?.map((item, index) => (
            <Fragment key={index}>
              <dt className="text-foreground">{item.detail ?? item.label}</dt>
              <dd className={cn("text-right whitespace-nowrap tabular-nums", usageColor(item.percent))}>{item.text}</dd>
            </Fragment>
          ))}
          <dt className="text-muted-foreground">Updated</dt>
          <dd className="text-right whitespace-nowrap text-muted-foreground tabular-nums">
            {new Date(reading.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
          </dd>
        </dl>
      ) : (
        <p className="text-muted-foreground">Reading…</p>
      )}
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
        {reading?.items?.map((item, index) => <Value key={index} item={item} />)}
      </HoverCardTrigger>
      <HoverCardContent className="w-auto min-w-64 max-w-sm" side="top">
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
