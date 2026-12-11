import { useEffect } from "react"

import { AgentLimitsCard, LIMIT_VALUE_TONE, type LimitTone, type UsageLimit } from "@/components/application/agent-limits/agent-limits-card"
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/base/hover-card/hover-card"
import { report } from "@/lib/report"
import { createStore } from "@/lib/store"
import { cx } from "@/utils/cx"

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

function usageTone(percent: number | undefined): LimitTone {
  if (percent === undefined || percent < WARM) return "default"
  if (percent < HOT) return "warm"
  return "hot"
}

function usageColor(percent: number | undefined): string {
  return LIMIT_VALUE_TONE[usageTone(percent)]
}

function usageLimit(item: UsageItem): UsageLimit {
  return {
    label: item.title ?? item.detail ?? item.label,
    value: item.text,
    used: item.percent === undefined ? undefined : item.percent / 100,
    resets: item.resets,
    tone: usageTone(item.percent),
  }
}

function Value({ item }: { item: UsageItem }) {
  return (
    <span className="flex items-center gap-1 whitespace-nowrap">
      <span className="text-text-secondary">{item.label}</span>
      <span className={cx("transition-colors duration-300", usageColor(item.percent))}>{item.text}</span>
    </span>
  )
}

export function ProviderCard({ provider, reading }: { provider: UsageProvider; reading: Reading | undefined }) {
  const updated = reading?.at === undefined ? "Reading…" : `Updated ${new Date(reading.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`
  return (
    <div data-usage-card={provider.id}>
      <AgentLimitsCard caption={updated} className="bg-transparent" limits={reading?.items?.map(usageLimit) ?? []} title={provider.name} />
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
        className="flex h-full cursor-default items-center gap-2 rounded-md px-1.5 transition-colors duration-100 hover:bg-background-tertiary-default"
        data-provider={provider.id}
        data-state={reading === undefined ? "reading" : "ok"}
      >
        <span className="flex shrink-0 text-text-primary">
          <Icon size={13} />
        </span>
        {reading === undefined ? <span className="text-text-secondary">…</span> : null}
        {reading?.items?.map((item, index) => <Value key={index} item={item} />)}
      </HoverCardTrigger>
      <HoverCardContent className="w-96 max-w-[calc(100vw-1rem)] p-0" side="top">
        <ProviderCard provider={provider} reading={reading} />
      </HoverCardContent>
    </HoverCard>
  )
}

export function UsageBar({ providers, readings }: { providers: readonly UsageProvider[]; readings: ReadonlyMap<string, Reading> }) {
  const shown = providers.filter((provider) => readings.get(provider.id)?.error == null)
  return (
    <div className="flex h-full min-w-0 items-center justify-end gap-1 overflow-hidden" data-usage-bar="">
      {shown.map((provider, index) => (
        <div key={provider.id} className="flex h-full items-center gap-1">
          {index > 0 ? <span className="text-text-tertiary">·</span> : null}
          <ProviderUsage provider={provider} reading={readings.get(provider.id)} />
        </div>
      ))}
    </div>
  )
}

export function UsageFooter({ providers }: { providers: readonly UsageProvider[] }) {
  return <UsageBar providers={providers} readings={useReadings(providers)} />
}
