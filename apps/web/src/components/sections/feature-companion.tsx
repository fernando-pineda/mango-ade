import { useState, type ReactNode } from "react"
import { AnimatePresence, motion } from "motion/react"
import { Folder } from "@/components/animate-ui/icons/folder"
import { Key } from "@/components/animate-ui/icons/key"
import { Layers } from "@/components/animate-ui/icons/layers"
import { Terminal } from "@/components/animate-ui/icons/terminal"
import { SmartphoneIcon } from "@/components/icons/brand-icons"
import { PhoneFrame } from "@/components/ui/device-frames"
import { FeatureBadge } from "@/components/ui/feature-badge"
import {
  IOS_SCREENSHOTS,
  type BadgeTone,
  type HeroTabId,
  type ScreenshotAsset,
} from "@/data/homepage"
import { cn } from "@/lib/cn"

interface ChipItem {
  readonly label: string
  readonly tab: HeroTabId
  readonly tone: BadgeTone
  readonly icon: ReactNode
}

const CHIPS: readonly ChipItem[] = [
  { label: "iOS App", tab: "ios", tone: "sky", icon: <SmartphoneIcon className="size-2.5" /> },
  { label: "Agents", tab: "agents", tone: "orange", icon: <Terminal size={11} /> },
  { label: "Tasks", tab: "tasks", tone: "violet", icon: <Layers size={11} /> },
  { label: "Apps", tab: "apps", tone: "rose", icon: <Folder size={11} /> },
  { label: "Vault", tab: "ios", tone: "fuchsia", icon: <Key size={11} /> },
]

const SCREEN_SHORT_LABELS: Record<string, string> = {
  "ios-agent": "Agent Chat",
  "ios-genui": "Generative UI",
  "ios-tasks": "Tasks Board",
  "ios-apps": "Mango Apps",
  "ios-widgets": "Widgets",
}

interface FeatureCompanionProps {
  readonly onInspectTab: (tab: HeroTabId) => void
  readonly onInspect: (items: readonly ScreenshotAsset[], index?: number) => void
}

export function FeatureCompanion({
  onInspectTab,
  onInspect,
}: FeatureCompanionProps) {
  const [activeIndex, setActiveIndex] = useState(0)
  const total = IOS_SCREENSHOTS.length
  const prevIndex = (activeIndex - 1 + total) % total
  const nextIndex = (activeIndex + 1) % total

  const activeScreen = IOS_SCREENSHOTS[activeIndex] ?? IOS_SCREENSHOTS[0]
  const prevScreen = IOS_SCREENSHOTS[prevIndex] ?? IOS_SCREENSHOTS[0]
  const nextScreen = IOS_SCREENSHOTS[nextIndex] ?? IOS_SCREENSHOTS[0]

  return (
    <section
      id="companion"
      aria-labelledby="companion-heading"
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
                title={"See " + chip.label.toLowerCase() + " in the hero"}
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
          id="companion-heading"
          className="font-display text-3xl leading-[1.12] font-[450] tracking-tight text-balance sm:text-4xl"
        >
          Your whole workspace, in your pocket
        </h2>

        <p className="mt-4 text-base leading-relaxed text-muted-foreground text-pretty">
          The native Mango iOS app mirrors the desktop: agent chat with Generative UI, the unified Tasks board, Mango Apps, and widget previews. Check machine health and reach the encrypted Vault, all over Tailscale QUIC.
        </p>

        <div className="mt-6 flex flex-wrap gap-1.5">
          {IOS_SCREENSHOTS.map((screen, idx) => {
            const active = idx === activeIndex
            return (
              <button
                key={screen.id}
                type="button"
                onClick={() => {
                  setActiveIndex(idx)
                }}
                className={cn(
                  "cursor-pointer rounded-full px-2.5 py-1 text-xs font-medium transition-colors",
                  active
                    ? "bg-foreground text-background"
                    : "bg-muted text-muted-foreground hover:text-foreground",
                )}
              >
                {SCREEN_SHORT_LABELS[screen.id] ?? screen.title}
              </button>
            )
          })}
        </div>

        <div className="mt-6 flex items-center gap-3">
          <button
            type="button"
            onClick={() => {
              onInspect(IOS_SCREENSHOTS, activeIndex)
            }}
            className="inline-flex h-10 cursor-pointer items-center gap-2 rounded-full bg-neutral-800 px-5 text-[15px] font-medium text-primary-foreground shadow-[var(--custom-shadow-primary)] transition-colors hover:bg-neutral-700 dark:bg-neutral-100 dark:hover:bg-neutral-200"
          >
            <SmartphoneIcon className="size-3.5" />
            <span>Inspect iOS Screens</span>
          </button>
        </div>
      </motion.div>

      <motion.div
        initial={{ opacity: 0, y: 22 }}
        whileInView={{ opacity: 1, y: 0 }}
        viewport={{ once: true, amount: 0.2 }}
        transition={{ duration: 0.5, delay: 0.08 }}
        className="min-w-0"
      >
        <div className="rounded-2xl bg-card p-4 shadow-(--custom-shadow) ring-1 ring-border/60 sm:p-6">
          <div className="mb-4 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <FeatureBadge tone="sky">
                <SmartphoneIcon className="size-3" />
              </FeatureBadge>
              <span className="text-sm font-medium text-foreground">Mango for iOS</span>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  setActiveIndex(prevIndex)
                }}
                aria-label="Previous iOS screen"
                className="cursor-pointer rounded-full border border-border/70 px-2.5 py-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
              >
                Prev
              </button>
              <button
                type="button"
                onClick={() => {
                  setActiveIndex(nextIndex)
                }}
                aria-label="Next iOS screen"
                className="cursor-pointer rounded-full border border-border/70 px-2.5 py-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
              >
                Next
              </button>
            </div>
          </div>

          <div className="relative flex items-center justify-center rounded-2xl bg-[#0b0b0c] px-4 py-7 ring-1 ring-white/10 sm:px-6 sm:py-9">
            <div className="hidden w-[176px] shrink-0 -mr-4 scale-90 opacity-65 transition-all duration-200 hover:opacity-95 sm:block">
              <button
                type="button"
                onClick={() => {
                  setActiveIndex(prevIndex)
                }}
                aria-label={"Select " + prevScreen.title}
                className="block w-full cursor-pointer text-left"
              >
                <PhoneFrame asset={prevScreen} />
              </button>
            </div>

            <div className="relative z-20 w-[238px] shrink-0 sm:w-[244px]">
              <AnimatePresence mode="wait" initial={false}>
                <motion.div
                  key={activeScreen.id}
                  initial={{ opacity: 0, y: 6, scale: 0.98 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: -6, scale: 0.98 }}
                  transition={{ duration: 0.2, ease: "easeOut" }}
                >
                  <PhoneFrame
                    asset={activeScreen}
                    onInspect={() => {
                      onInspect(IOS_SCREENSHOTS, activeIndex)
                    }}
                  />
                </motion.div>
              </AnimatePresence>
            </div>

            <div className="hidden w-[176px] shrink-0 -ml-4 scale-90 opacity-65 transition-all duration-200 hover:opacity-95 sm:block">
              <button
                type="button"
                onClick={() => {
                  setActiveIndex(nextIndex)
                }}
                aria-label={"Select " + nextScreen.title}
                className="block w-full cursor-pointer text-left"
              >
                <PhoneFrame asset={nextScreen} />
              </button>
            </div>
          </div>

          <div className="mt-4 flex flex-wrap items-start justify-between gap-2 px-1">
            <div className="min-w-0">
              <p className="text-xs font-medium text-foreground">{activeScreen.title}</p>
              <p className="mt-0.5 text-xs text-muted-foreground">{activeScreen.caption}</p>
            </div>
            <span className="font-mono text-[11px] text-muted-foreground">
              {String(activeIndex + 1)} / {String(total)}
            </span>
          </div>
        </div>
      </motion.div>
    </section>
  )
}
