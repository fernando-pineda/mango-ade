import { useEffect } from "react"
import { DescriptionList, HoverCard, Text } from "rift-ds"

import { report } from "@/lib/report"
import { createStore } from "@/lib/store"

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

function usageTone(percent: number | undefined): "default" | "warning" | "error" {
  if (percent === undefined || percent < WARM) return "default"
  if (percent < HOT) return "warning"
  return "error"
}

function Value({ item }: { item: UsageItem }) {
  return (
    <span className="flex items-center gap-1 whitespace-nowrap">
      <Text as="span" tier="caption" tone="neutral">
        {item.label}
      </Text>
      <Text as="span" className="transition-colors duration-300" numeric tier="caption" tone={usageTone(item.percent)}>
        {item.text}
      </Text>
    </span>
  )
}

export function ProviderCard({ provider, reading }: { provider: UsageProvider; reading: Reading | undefined }) {
  return (
    <div className="flex flex-col gap-2" data-usage-card={provider.id}>
      <Text as="span" tier="paragraph-sm" weight="emphasis">
        {provider.name}
      </Text>
      {reading?.error ? (
        <Text tier="paragraph-sm" tone="error">
          {reading.error}
        </Text>
      ) : null}
      {reading ? (
        <DescriptionList
          align="end"
          items={[
            ...(reading.items ?? []).map((item) => ({
              term: <Text as="span" tier="paragraph-sm">{item.detail ?? item.label}</Text>,
              details: (
                <Text as="span" className="whitespace-nowrap" numeric tier="paragraph-sm" tone={usageTone(item.percent)}>
                  {item.text}
                </Text>
              ),
            })),
            {
              term: "Updated",
              details: (
                <Text as="span" className="whitespace-nowrap" numeric tier="paragraph-sm" tone="neutral">
                  {new Date(reading.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                </Text>
              ),
            },
          ]}
          layout="inline"
          size="compact"
          termWidth="wide"
        />
      ) : (
        <Text tier="paragraph-sm" tone="neutral">
          Reading…
        </Text>
      )}
    </div>
  )
}

function ProviderUsage({ provider, reading }: { provider: UsageProvider; reading: Reading | undefined }) {
  const Icon = provider.icon
  return (
    <HoverCard className="h-full" content={<ProviderCard provider={provider} reading={reading} />} position="top">
      <button
        aria-label={provider.name}
        className="flex h-full cursor-default items-center gap-2 rounded-md px-1.5 transition-colors duration-100 hover:bg-(--color-bg-container-secondary)"
        data-provider={provider.id}
        data-state={reading === undefined ? "reading" : reading.error === null ? "ok" : "error"}
        type="button"
      >
        <Text as="span" className="flex shrink-0" tone={reading?.error ? "neutral" : "default"}>
          <Icon size={13} />
        </Text>
        {reading === undefined ? (
          <Text as="span" tier="caption" tone="neutral">
            …
          </Text>
        ) : null}
        {reading?.error ? (
          <Text as="span" tier="caption" tone="error">
            !
          </Text>
        ) : null}
        {reading?.items?.map((item, index) => <Value key={index} item={item} />)}
      </button>
    </HoverCard>
  )
}

export function UsageBar({ providers, readings }: { providers: readonly UsageProvider[]; readings: ReadonlyMap<string, Reading> }) {
  return (
    <div className="flex h-full min-w-0 items-center justify-end gap-1 overflow-hidden" data-usage-bar="">
      {providers.map((provider, index) => (
        <div key={provider.id} className="flex h-full items-center gap-1">
          {index > 0 ? (
            <Text as="span" tier="caption" tone="neutral">
              ·
            </Text>
          ) : null}
          <ProviderUsage provider={provider} reading={readings.get(provider.id)} />
        </div>
      ))}
    </div>
  )
}

export function UsageFooter({ providers }: { providers: readonly UsageProvider[] }) {
  return <UsageBar providers={providers} readings={useReadings(providers)} />
}
