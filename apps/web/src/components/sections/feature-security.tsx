import { useState, type ReactNode } from "react"
import { AnimatePresence, motion } from "motion/react"
import { Key } from "@/components/animate-ui/icons/key"
import { Terminal } from "@/components/animate-ui/icons/terminal"
import { ShieldIcon, SmartphoneIcon } from "@/components/icons/brand-icons"
import { FeatureBadge } from "@/components/ui/feature-badge"
import { PillLink } from "@/components/ui/pill-button"
import {
  DEFAULT_SELECTED_GUARD_ID,
  GUARD_DOTS,
  type BadgeTone,
  type HeroTabId,
} from "@/data/homepage"
import { cn } from "@/lib/cn"

interface ChipItem {
  readonly label: string
  readonly tab: HeroTabId
  readonly tone: BadgeTone
  readonly icon: ReactNode
}

const CHIPS: readonly ChipItem[] = [
  { label: "Vault", tab: "vault", tone: "fuchsia", icon: <Key size={11} /> },
  { label: "iOS", tab: "ios", tone: "amber", icon: <SmartphoneIcon className="size-2.5" /> },
]

interface FeatureSecurityProps {
  readonly onInspectTab: (tab: HeroTabId) => void
}

export function FeatureSecurity({ onInspectTab }: FeatureSecurityProps) {
  const [selectedId, setSelectedId] = useState(DEFAULT_SELECTED_GUARD_ID)

  const selected =
    GUARD_DOTS.find((dot) => dot.id === selectedId) ?? GUARD_DOTS[0]

  return (
    <section
      id="companion"
      aria-labelledby="security-heading"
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
          id="security-heading"
          className="font-display text-3xl leading-[1.12] font-[450] tracking-tight text-balance sm:text-4xl"
        >
          Safe secrets, pocket control
        </h2>

        <p className="mt-4 text-base leading-relaxed text-muted-foreground text-pretty">
          Inject credentials without exposing them to agent context, and steer live Host sessions from your iPhone over Tailscale.
        </p>

        <div className="mt-7">
          <PillLink href="#workspace-demo" variant="primary" size="md" className="px-5">
            Explore Vault & iOS
          </PillLink>
        </div>
      </motion.div>

      <motion.div
        initial={{ opacity: 0, y: 22 }}
        whileInView={{ opacity: 1, y: 0 }}
        viewport={{ once: true, amount: 0.2 }}
        transition={{ duration: 0.5, delay: 0.08 }}
        className="relative pb-4 sm:pb-24"
      >
        <div className="rounded-2xl bg-card p-5 shadow-(--custom-shadow) ring-1 ring-border/60 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <FeatureBadge tone="fuchsia">
                <ShieldIcon className="size-3" />
              </FeatureBadge>
              <span className="text-sm font-medium text-foreground">Vault & boundary guard</span>
            </div>
            <div className="flex items-center gap-3 font-mono text-xs tabular-nums">
              <span className="text-muted-foreground">26 checks</span>
              <span className="text-foreground">100% isolated</span>
            </div>
          </div>

          <div className="mt-6 grid grid-cols-[1.8rem_1fr] gap-x-2">
            <div className="relative h-48 font-mono text-[11px] tabular-nums text-muted-foreground">
              <span className="absolute top-0 right-1">1.0</span>
              <span className="absolute top-1/2 right-1 -translate-y-1/2">0.5</span>
              <span className="absolute right-1 bottom-0">0.0</span>
            </div>

            <div>
              <div className="relative h-48 border-b border-border/50">
                <div className="pointer-events-none absolute inset-x-0 top-[36%] border-t border-dashed border-border/70" />
                <span className="pointer-events-none absolute top-[38%] right-0 font-mono text-[10px] text-rose-500">
                  policy
                </span>

                {GUARD_DOTS.map((dot) => {
                  const isSelected = selected?.id === dot.id
                  return (
                    <button
                      key={dot.id}
                      type="button"
                      onClick={() => {
                        setSelectedId(dot.id)
                      }}
                      aria-label={dot.title + " at " + dot.time}
                      style={{
                        left: String(dot.xPct) + "%",
                        top: String(dot.yPct) + "%",
                      }}
                      className="absolute -translate-x-1/2 -translate-y-1/2 cursor-pointer p-1.5 outline-none"
                    >
                      {isSelected ? (
                        <motion.span
                          layoutId="guard-dot-ring"
                          className={cn(
                            "absolute inset-0 rounded-full ring-2",
                            dot.passed
                              ? "bg-emerald-500/20 ring-emerald-500"
                              : "bg-rose-500/20 ring-rose-500",
                          )}
                        />
                      ) : null}
                      <span
                        className={cn(
                          "relative block size-2 rounded-full transition-transform hover:scale-125",
                          dot.passed ? "bg-emerald-500" : "bg-rose-500",
                        )}
                      />
                    </button>
                  )
                })}
              </div>

              <div className="mt-2 flex justify-between font-mono text-[11px] tabular-nums text-muted-foreground">
                <span>00:00</span>
                <span>06:00</span>
                <span>12:00</span>
              </div>
            </div>
          </div>
        </div>

        {selected ? (
          <motion.div
            whileHover={{ y: -2 }}
            transition={{ duration: 0.2 }}
            className="mt-4 w-full rounded-2xl bg-card/95 p-4 shadow-(--custom-shadow-lifted) ring-1 ring-border/70 backdrop-blur-md sm:absolute sm:right-4 sm:bottom-0 sm:mt-0 sm:w-[330px]"
          >
            <AnimatePresence mode="wait" initial={false}>
              <motion.div
                key={selected.id}
                initial={{ opacity: 0, y: 4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                transition={{ duration: 0.16 }}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <FeatureBadge tone={selected.passed ? "emerald" : "fuchsia"}>
                      <ShieldIcon className="size-3" />
                    </FeatureBadge>
                    <span className="text-sm font-medium text-foreground">{selected.title}</span>
                  </div>
                  <span
                    className={cn(
                      "rounded-full px-2 py-0.5 text-[11px] font-medium",
                      selected.passed
                        ? "bg-emerald-500/15 text-emerald-500"
                        : "bg-rose-500/15 text-rose-500",
                    )}
                  >
                    {selected.badge}
                  </span>
                </div>

                <div className="mt-3 rounded-xl border border-dashed border-border/80 bg-sidebar/60 p-3">
                  <div className="text-[11px] text-muted-foreground">
                    Policy decision · {selected.time}
                  </div>
                  <p className="mt-1.5 text-xs leading-relaxed text-foreground">
                    {selected.reason}
                  </p>
                </div>

                <div className="mt-3 flex items-start gap-2 text-xs text-muted-foreground">
                  <Terminal size={13} className="mt-0.5 shrink-0 text-amber-500" />
                  <span className="font-mono text-[11px] leading-relaxed text-foreground/85">
                    {selected.sample}
                  </span>
                </div>
              </motion.div>
            </AnimatePresence>
          </motion.div>
        ) : null}
      </motion.div>
    </section>
  )
}
