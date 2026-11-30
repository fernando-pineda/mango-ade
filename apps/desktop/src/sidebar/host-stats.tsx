import { useEffect, useState } from "react"

import { hostStats, type HostStats } from "@/lib/ipc"
import { cn } from "@/lib/utils"

const POLL_MS = 3_000
const WARM = 0.6
const HOT = 0.85

function useHostStats(connected: boolean): HostStats | null {
  const [stats, setStats] = useState<HostStats | null>(null)
  useEffect(() => {
    if (!connected) return
    let current = true
    const load = () => {
      if (document.hidden) return
      hostStats().then(
        (next) => {
          if (current) setStats(next)
        },
        (error: unknown) => {
          console.warn("host stats unavailable", error)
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
  }, [connected])
  return connected ? stats : null
}

function Value({ label, percent, load }: { label: string; percent: number; load: number }) {
  return (
    <span data-level={load >= HOT ? "hot" : load >= WARM ? "warm" : "calm"}>
      {label}{" "}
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

export function HostStatsLine({ connected }: { connected: boolean }) {
  const stats = useHostStats(connected)
  if (stats === null) return null
  return (
    <div className="flex items-center gap-1.5 tabular-nums" data-host-stats>
      <Value label="CPU" load={stats.cpuPercent / (Math.max(stats.cores, 1) * 100)} percent={stats.cpuPercent} />
      <span>·</span>
      <Value label="RAM" load={stats.ramPercent / 100} percent={stats.ramPercent} />
      <span>·</span>
      <Value label="Disk" load={stats.diskPercent / 100} percent={stats.diskPercent} />
    </div>
  )
}
