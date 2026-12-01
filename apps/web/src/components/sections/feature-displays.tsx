import { useState, type ReactNode } from "react"
import { motion } from "motion/react"
import { ArrowUp } from "@/components/animate-ui/icons/arrow-up"
import { Bot } from "@/components/animate-ui/icons/bot"
import { Copy } from "@/components/animate-ui/icons/copy"
import { Globe } from "@/components/animate-ui/icons/globe"
import { Key } from "@/components/animate-ui/icons/key"
import { Layers } from "@/components/animate-ui/icons/layers"
import { Plus } from "@/components/animate-ui/icons/plus"
import { RefreshCw } from "@/components/animate-ui/icons/refresh-cw"
import { Terminal } from "@/components/animate-ui/icons/terminal"
import { MicIcon, WrenchIcon } from "@/components/icons/brand-icons"
import { FeatureBadge } from "@/components/ui/feature-badge"
import { PillLink } from "@/components/ui/pill-button"
import { WATERFALL_SPANS, type BadgeTone, type HeroTabId, type WaterfallSpan } from "@/data/homepage"
import { cn } from "@/lib/cn"

interface ChipItem {
  readonly label: string
  readonly tab: HeroTabId
  readonly tone: BadgeTone
  readonly icon: ReactNode
}

const CHIPS: readonly ChipItem[] = [
  { label: "Displays", tab: "displays", tone: "emerald", icon: <Globe size={11} /> },
  { label: "Bots", tab: "bots", tone: "violet", icon: <Bot size={11} /> },
  { label: "Timeline", tab: "timeline", tone: "orange", icon: <Layers size={11} /> },
]

function spanBarClass(tone: WaterfallSpan["tone"]): string {
  switch (tone) {
    case "violet":
      return "bg-violet-500"
    case "orange":
      return "bg-orange-400"
    case "blue":
      return "bg-sky-500"
    case "emerald":
      return "bg-emerald-500"
    default:
      return "bg-neutral-400 dark:bg-neutral-500"
  }
}

function spanIcon(kind: WaterfallSpan["kind"]): ReactNode {
  switch (kind) {
    case "root":
      return <Layers size={10} />
    case "agent":
      return <Terminal size={10} />
    case "vault":
      return <Key size={10} />
    case "message":
      return <Bot size={10} />
    default:
      return <Globe size={10} />
  }
}

function spanBadgeTone(tone: WaterfallSpan["tone"]): BadgeTone {
  switch (tone) {
    case "violet":
      return "violet"
    case "orange":
      return "orange"
    case "blue":
      return "sky"
    case "emerald":
      return "emerald"
    default:
      return "amber"
  }
}

interface FeatureDisplaysProps {
  readonly onInspectTab: (tab: HeroTabId) => void
}

export function FeatureDisplays({ onInspectTab }: FeatureDisplaysProps) {
  const [selectedSpanId, setSelectedSpanId] = useState("report")

  return (
    <section
      id="displays"
      aria-labelledby="displays-heading"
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
          id="displays-heading"
          className="font-display text-3xl leading-[1.12] font-[450] tracking-tight text-balance sm:text-4xl"
        >
          Watch and take control
        </h2>

        <p className="mt-4 text-base leading-relaxed text-muted-foreground text-pretty">
          Follow every browser click, vault fill, and ACP bot turn in one place. Step into any agent display anytime without losing state.
        </p>

        <div className="mt-7">
          <PillLink href="#workspace-demo" variant="primary" size="md" className="px-5">
            Explore displays
          </PillLink>
        </div>
      </motion.div>

      <motion.div
        initial={{ opacity: 0, y: 22 }}
        whileInView={{ opacity: 1, y: 0 }}
        viewport={{ once: true, amount: 0.2 }}
        transition={{ duration: 0.5, delay: 0.08 }}
        className="relative pt-4 sm:pt-48"
      >
        <motion.div
          whileHover={{ y: -2 }}
          transition={{ duration: 0.2 }}
          className="mb-4 w-full rounded-2xl bg-card/95 p-4 shadow-(--custom-shadow-lifted) ring-1 ring-border/70 backdrop-blur-md sm:absolute sm:top-0 sm:right-2 sm:z-20 sm:mb-0 sm:w-[340px]"
        >
          <div className="space-y-3.5 text-[13px]">
            <div className="ml-auto max-w-[88%] rounded-2xl rounded-br-sm bg-secondary px-3.5 py-2.5 text-foreground">
              Open staging on display :42, log in with Vault, and verify the responsive homepage.
              <div className="mt-1 text-right font-mono text-[10px] text-muted-foreground">
                10:42 ✓✓
              </div>
            </div>

            <div className="flex items-start gap-2.5">
              <FeatureBadge tone="violet" className="mt-0.5 size-5">
                <Bot size={11} />
              </FeatureBadge>
              <div className="min-w-0 flex-1 space-y-2">
                <p className="leading-relaxed text-foreground">
                  Opened staging in isolated Chrome on display :42, filled credentials via Vault, and confirmed zero layout overflow on desktop and iOS.
                </p>
                <div className="space-y-1 font-mono text-[11px] text-muted-foreground">
                  <div className="flex items-center gap-1.5">
                    <WrenchIcon />
                    <span>mango-browser-open</span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <WrenchIcon />
                    <span>mango-vault-fill</span>
                  </div>
                </div>
                <div className="flex items-center gap-3 pt-0.5 text-muted-foreground/60">
                  <Copy size={12} />
                  <RefreshCw size={12} />
                </div>
              </div>
            </div>
          </div>

          <div className="mt-4 flex flex-col gap-2 rounded-2xl bg-muted/50 px-3 pt-2.5 pb-2 shadow-(--custom-shadow)">
            <span className="px-1 text-xs text-muted-foreground">Message Mango Bot</span>
            <div className="flex items-center gap-1">
              <span className="flex size-7 items-center justify-center rounded-full text-muted-foreground">
                <Plus size={14} />
              </span>
              <span className="ml-auto flex size-7 items-center justify-center text-muted-foreground">
                <MicIcon className="size-3.5" />
              </span>
              <span className="flex size-7 items-center justify-center rounded-full bg-foreground text-background">
                <ArrowUp size={14} />
              </span>
            </div>
          </div>
        </motion.div>

        <div className="rounded-2xl bg-card p-4 shadow-(--custom-shadow) ring-1 ring-border/60 sm:p-5">
          <div className="mb-2 grid grid-cols-[minmax(0,1.25fr)_1fr_88px] items-center px-2 font-mono text-[10px] text-muted-foreground">
            <span>Execution timeline</span>
            <span>0s</span>
            <span className="text-right">Duration</span>
          </div>

          <div className="space-y-1">
            {WATERFALL_SPANS.map((span) => {
              const selected = selectedSpanId === span.id
              return (
                <button
                  key={span.id}
                  type="button"
                  onClick={() => {
                    setSelectedSpanId(span.id)
                  }}
                  className={cn(
                    "grid w-full cursor-pointer grid-cols-[minmax(0,1.25fr)_1fr_88px] items-center gap-2 rounded-lg px-2 py-2 text-left transition-colors",
                    selected
                      ? "bg-muted/65 ring-1 ring-border/70"
                      : "hover:bg-muted/35",
                  )}
                >
                  <div
                    className="flex min-w-0 items-center gap-2"
                    style={{ paddingLeft: span.depth * 14 }}
                  >
                    <FeatureBadge tone={spanBadgeTone(span.tone)} className="size-4">
                      {spanIcon(span.kind)}
                    </FeatureBadge>
                    <span className="truncate font-mono text-xs text-foreground">
                      {span.name}
                    </span>
                  </div>

                  <div className="relative h-2 w-full rounded-full bg-border/35">
                    <motion.div
                      initial={{ scaleX: 0 }}
                      whileInView={{ scaleX: 1 }}
                      viewport={{ once: true }}
                      transition={{ duration: 0.4 }}
                      style={{
                        left: String(span.startPct) + "%",
                        width: String(span.widthPct) + "%",
                        transformOrigin: "left",
                      }}
                      className={cn(
                        "absolute inset-y-0 rounded-full",
                        spanBarClass(span.tone),
                      )}
                    />
                  </div>

                  <div className="text-right">
                    <div className="font-mono text-xs tabular-nums text-foreground">
                      {span.duration}
                    </div>
                    <div className="truncate font-mono text-[10px] text-muted-foreground">
                      {span.detail}
                    </div>
                  </div>
                </button>
              )
            })}
          </div>
        </div>
      </motion.div>
    </section>
  )
}
