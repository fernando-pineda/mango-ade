import { useState, type ReactNode } from "react"
import { motion } from "motion/react"
import { Folder } from "@/components/animate-ui/icons/folder"
import { Gauge } from "@/components/animate-ui/icons/gauge"
import { Layers } from "@/components/animate-ui/icons/layers"
import { Terminal } from "@/components/animate-ui/icons/terminal"
import { SmartphoneIcon } from "@/components/icons/brand-icons"
import { FeatureBadge } from "@/components/ui/feature-badge"
import { PillLink } from "@/components/ui/pill-button"
import { LATENCY_BUCKETS, type BadgeTone, type HeroTabId } from "@/data/homepage"
import { cn } from "@/lib/cn"

type SeriesKey = "local" | "vps" | "mobile"

interface ChipItem {
  readonly label: string
  readonly tab: HeroTabId
  readonly tone: BadgeTone
  readonly icon: ReactNode
}

const CHIPS: readonly ChipItem[] = [
  { label: "Agents", tab: "agents", tone: "orange", icon: <Terminal size={11} /> },
  { label: "Displays", tab: "displays", tone: "emerald", icon: <Gauge size={11} /> },
  { label: "Files", tab: "files", tone: "sky", icon: <Folder size={11} /> },
  { label: "Timeline", tab: "timeline", tone: "amber", icon: <Layers size={11} /> },
]

const SERIES_META: readonly {
  readonly key: SeriesKey
  readonly label: string
  readonly dotClass: string
  readonly barClass: string
}[] = [
  { key: "local", label: "macOS Local", dotClass: "bg-lime-400/80", barClass: "bg-lime-500/75 dark:bg-lime-400/70" },
  { key: "vps", label: "VPS QUIC", dotClass: "bg-orange-400", barClass: "bg-orange-500/85 dark:bg-orange-400/85" },
  { key: "mobile", label: "iOS Mobile", dotClass: "bg-sky-400", barClass: "bg-sky-500 dark:bg-sky-400" },
]

const AGENT_RAM_CARDS = [
  { name: "orchestrator", value: "24 MB", pct: 74, tone: "orange" as const, bar: "bg-orange-400" },
  { name: "worker-web", value: "31 MB", pct: 92, tone: "violet" as const, bar: "bg-violet-400" },
  { name: "worker-ios", value: "19 MB", pct: 58, tone: "emerald" as const, bar: "bg-emerald-400" },
]

const PLACE_CARDS = [
  { name: "Host · prod-vps", value: "1.4ms", pct: 80, tone: "emerald" as const },
  { name: "Local · MacBook", value: "0.3ms", pct: 96, tone: "violet" as const },
  { name: "iPhone 16 Pro", value: "QUIC", pct: 64, tone: "rose" as const },
]

interface FeatureWorkspaceProps {
  readonly onInspectTab: (tab: HeroTabId) => void
}

export function FeatureWorkspace({ onInspectTab }: FeatureWorkspaceProps) {
  const [focusedSeries, setFocusedSeries] = useState<SeriesKey | null>(null)

  const toggleSeries = (key: SeriesKey) => {
    setFocusedSeries((prev) => (prev === key ? null : key))
  }

  return (
    <section
      id="workspace"
      aria-labelledby="workspace-heading"
      className="mx-auto grid w-full max-w-7xl items-center gap-10 px-5 py-16 sm:px-8 sm:py-24 lg:grid-cols-[1fr_2fr] lg:gap-16"
    >
      <motion.div
        initial={{ opacity: 0, y: 16 }}
        whileInView={{ opacity: 1, y: 0 }}
        viewport={{ once: true, amount: 0.3 }}
        transition={{ duration: 0.45 }}
        className="max-w-sm"
      >
        <ul className="mb-5 flex list-none flex-wrap gap-x-4 gap-y-2">
          {CHIPS.map((chip) => (
            <li key={chip.label}>
              <button
                type="button"
                onClick={() => {
                  onInspectTab(chip.tab)
                }}
                title={"See " + chip.label.toLowerCase() + " in the demo"}
                className="-mx-1.5 -my-1 flex cursor-pointer items-center gap-1.5 rounded-md px-1.5 py-1 text-[13px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              >
                <FeatureBadge tone={chip.tone} className="size-4">
                  {chip.icon}
                </FeatureBadge>
                <span>{chip.label}</span>
              </button>
            </li>
          ))}
        </ul>

        <h2
          id="workspace-heading"
          className="font-display text-3xl leading-[1.12] font-[450] tracking-tight text-balance sm:text-4xl"
        >
          Every agent, zero latency
        </h2>

        <p className="mt-4 text-base leading-relaxed text-muted-foreground text-pretty">
          Native Tauri 2 desktop and Rust session holders keep every PTY warm across daemon restarts and Tailscale reconnects.
        </p>

        <div className="mt-7">
          <PillLink
            href="#workspace-demo"
            variant="primary"
            size="md"
            className="px-5"
          >
            Explore workspace
          </PillLink>
        </div>
      </motion.div>

      <motion.div
        initial={{ opacity: 0, y: 22 }}
        whileInView={{ opacity: 1, y: 0 }}
        viewport={{ once: true, amount: 0.2 }}
        transition={{ duration: 0.5, delay: 0.08 }}
        className="relative py-6 sm:py-12"
      >
        <div className="rounded-2xl bg-card p-5 shadow-(--custom-shadow) ring-1 ring-border/60 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-3 sm:pr-68">
            <span className="text-sm font-medium text-foreground">Key-to-screen throughput</span>
            <div className="flex flex-wrap items-center gap-3">
              {SERIES_META.map((s) => {
                const dimmed = focusedSeries !== null && focusedSeries !== s.key
                return (
                  <button
                    key={s.key}
                    type="button"
                    onClick={() => {
                      toggleSeries(s.key)
                    }}
                    className={cn(
                      "flex cursor-pointer items-center gap-1.5 text-xs transition-opacity hover:text-foreground",
                      dimmed ? "text-muted-foreground/40 opacity-50" : "text-muted-foreground",
                    )}
                  >
                    <span className={cn("size-2 rounded-full", s.dotClass)} />
                    <span className="font-mono">{s.label}</span>
                  </button>
                )
              })}
            </div>
          </div>

          <div className="mt-6 grid grid-cols-[2.1rem_1fr] gap-x-2">
            <div className="flex h-44 flex-col justify-between pb-5 text-right font-mono text-[11px] tabular-nums text-muted-foreground/80">
              <span>60fps</span>
              <span>45fps</span>
              <span>30fps</span>
              <span>15fps</span>
              <span>0ms</span>
            </div>

            <div>
              <div className="relative flex h-44 items-end justify-between gap-1.5 border-b border-border/50 pb-1">
                <div className="pointer-events-none absolute inset-x-0 top-0 border-t border-dashed border-border/30" />
                <div className="pointer-events-none absolute inset-x-0 top-1/3 border-t border-dashed border-border/30" />
                <div className="pointer-events-none absolute inset-x-0 top-2/3 border-t border-dashed border-border/30" />

                {LATENCY_BUCKETS.map((bucket, idx) => {
                  const localH = Math.round(bucket.local * 1.45)
                  const vpsH = Math.round((bucket.vps - bucket.local) * 1.35)
                  const mobileH = Math.round((bucket.mobile - bucket.vps) * 1.1)

                  return (
                    <div
                      key={idx}
                      className="flex h-full flex-1 flex-col items-center justify-end gap-0.5"
                    >
                      <motion.span
                        initial={{ scaleY: 0 }}
                        whileInView={{ scaleY: 1 }}
                        viewport={{ once: true }}
                        transition={{ duration: 0.45, delay: idx * 0.015 }}
                        style={{ height: mobileH, transformOrigin: "bottom" }}
                        className={cn(
                          "w-1.5 rounded-full transition-opacity",
                          "bg-sky-500 dark:bg-sky-400",
                          focusedSeries && focusedSeries !== "mobile" ? "opacity-20" : "opacity-95",
                        )}
                      />
                      <motion.span
                        initial={{ scaleY: 0 }}
                        whileInView={{ scaleY: 1 }}
                        viewport={{ once: true }}
                        transition={{ duration: 0.45, delay: idx * 0.015 + 0.03 }}
                        style={{ height: vpsH, transformOrigin: "bottom" }}
                        className={cn(
                          "w-1.5 rounded-full transition-opacity",
                          "bg-orange-500/85 dark:bg-orange-400/85",
                          focusedSeries && focusedSeries !== "vps" ? "opacity-20" : "opacity-95",
                        )}
                      />
                      <motion.span
                        initial={{ scaleY: 0 }}
                        whileInView={{ scaleY: 1 }}
                        viewport={{ once: true }}
                        transition={{ duration: 0.45, delay: idx * 0.015 + 0.06 }}
                        style={{ height: localH, transformOrigin: "bottom" }}
                        className={cn(
                          "w-1.5 rounded-full transition-opacity",
                          "bg-lime-500/75 dark:bg-lime-400/70",
                          focusedSeries && focusedSeries !== "local" ? "opacity-20" : "opacity-95",
                        )}
                      />
                    </div>
                  )
                })}
              </div>

              <div className="mt-2 flex justify-between font-mono text-[11px] tabular-nums text-muted-foreground/80">
                <span>10:00</span>
                <span>14:00</span>
                <span>18:00</span>
                <span>22:00</span>
              </div>
            </div>
          </div>
        </div>

        <motion.div
          whileHover={{ y: -2 }}
          transition={{ duration: 0.2 }}
          className="mt-4 w-full rounded-2xl bg-card/95 p-4 shadow-(--custom-shadow-lifted) ring-1 ring-border/70 backdrop-blur-md sm:absolute sm:-top-10 sm:right-4 sm:mt-0 sm:w-64"
        >
          <div className="space-y-3">
            {AGENT_RAM_CARDS.map((item) => (
              <div key={item.name} className="space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="flex items-center gap-2 font-medium text-foreground">
                    <FeatureBadge tone={item.tone} className="size-4">
                      <Terminal size={10} />
                    </FeatureBadge>
                    <span>{item.name}</span>
                  </span>
                  <span className="font-mono tabular-nums text-foreground">{item.value}</span>
                </div>
                <div className="h-[2px] w-full overflow-hidden rounded-full bg-border/60">
                  <div
                    className={cn("ml-auto h-full rounded-full", item.bar)}
                    style={{ width: String(item.pct) + "%" }}
                  />
                </div>
              </div>
            ))}
          </div>
        </motion.div>

        <motion.div
          whileHover={{ y: -2 }}
          transition={{ duration: 0.2 }}
          className="mt-3 w-full rounded-2xl bg-card/95 p-4 shadow-(--custom-shadow-lifted) ring-1 ring-border/70 backdrop-blur-md sm:absolute sm:right-6 sm:-bottom-8 sm:mt-0 sm:w-64"
        >
          <div className="space-y-3">
            {PLACE_CARDS.map((place) => (
              <div key={place.name} className="space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="flex items-center gap-2 font-medium text-foreground">
                    <FeatureBadge tone={place.tone} className="size-4">
                      {place.name.includes("iPhone") ? (
                        <SmartphoneIcon className="size-2.5" />
                      ) : (
                        <Gauge size={10} />
                      )}
                    </FeatureBadge>
                    <span>{place.name}</span>
                  </span>
                  <span className="font-mono tabular-nums text-foreground">{place.value}</span>
                </div>
                <div className="h-[2px] w-full overflow-hidden rounded-full bg-border/60">
                  <div
                    className="ml-auto h-full rounded-full bg-muted-foreground/50"
                    style={{ width: String(place.pct) + "%" }}
                  />
                </div>
              </div>
            ))}
          </div>
        </motion.div>
      </motion.div>
    </section>
  )
}
