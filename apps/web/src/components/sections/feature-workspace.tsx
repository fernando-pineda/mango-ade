import { useState, type ReactNode } from "react"
import { AnimatePresence, motion } from "motion/react"
import { Layers } from "@/components/animate-ui/icons/layers"
import { Terminal } from "@/components/animate-ui/icons/terminal"
import { SmartphoneIcon } from "@/components/icons/brand-icons"
import { DesktopFrame } from "@/components/ui/device-frames"
import { FeatureBadge } from "@/components/ui/feature-badge"
import { PillLink } from "@/components/ui/pill-button"
import {
  DESKTOP_SCREENSHOTS,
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
  { label: "Split Panes", tab: "agents", tone: "orange", icon: <Terminal size={11} /> },
  { label: "Workers Tree", tab: "workers", tone: "amber", icon: <Layers size={11} /> },
  { label: "iOS App", tab: "ios", tone: "sky", icon: <SmartphoneIcon className="size-2.5" /> },
]

interface WorkspaceView {
  readonly id: string
  readonly label: string
  readonly asset: ScreenshotAsset
}

const DEFAULT_WORKSPACE_VIEW: WorkspaceView = {
  id: "workers",
  label: "Bot-spawned Workers",
  asset: DESKTOP_SCREENSHOTS.workers,
}

const WORKSPACE_VIEWS: readonly WorkspaceView[] = [
  DEFAULT_WORKSPACE_VIEW,
  {
    id: "release",
    label: "Checks & QUIC Stream",
    asset: DESKTOP_SCREENSHOTS.release,
  },
]

const WORKSPACE_GALLERY = WORKSPACE_VIEWS.map((view) => view.asset)

interface FeatureWorkspaceProps {
  readonly onInspectTab: (tab: HeroTabId) => void
  readonly onInspect: (items: readonly ScreenshotAsset[], index?: number) => void
}

export function FeatureWorkspace({
  onInspectTab,
  onInspect,
}: FeatureWorkspaceProps) {
  const [selectedId, setSelectedId] = useState(DEFAULT_WORKSPACE_VIEW.id)
  const activeIndex = WORKSPACE_VIEWS.findIndex((v) => v.id === selectedId)
  const activeView = WORKSPACE_VIEWS[activeIndex] ?? DEFAULT_WORKSPACE_VIEW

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
          id="workspace-heading"
          className="font-display text-3xl leading-[1.12] font-[450] tracking-tight text-balance sm:text-4xl"
        >
          One workspace across Mac and VPS
        </h2>

        <p className="mt-4 text-base leading-relaxed text-muted-foreground text-pretty">
          Watch local and remote agents share one live sidebar, isolated git worktrees, and persistent PTY holders that reconnect cleanly after every restart.
        </p>

        <div className="mt-7">
          <PillLink href="#workspace-demo" variant="primary" size="md" className="px-5">
            Explore Workspace
          </PillLink>
        </div>
      </motion.div>

      <motion.div
        initial={{ opacity: 0, y: 22 }}
        whileInView={{ opacity: 1, y: 0 }}
        viewport={{ once: true, amount: 0.2 }}
        transition={{ duration: 0.5, delay: 0.08 }}
        className="min-w-0"
      >
        <div className="rounded-2xl bg-card p-3 shadow-(--custom-shadow) ring-1 ring-border/60 sm:p-4">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {WORKSPACE_VIEWS.map((view) => {
                const active = view.id === activeView.id
                return (
                  <button
                    key={view.id}
                    type="button"
                    onClick={() => {
                      setSelectedId(view.id)
                    }}
                    className={cn(
                      "cursor-pointer rounded-full px-3 py-1 text-xs font-medium transition-colors",
                      active
                        ? "bg-foreground text-background"
                        : "bg-muted text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {view.label}
                  </button>
                )
              })}
            </div>
            <span className="font-mono text-[11px] text-muted-foreground">
              {activeView.asset.subtitle}
            </span>
          </div>

          <AnimatePresence mode="wait" initial={false}>
            <motion.div
              key={activeView.asset.id}
              initial={{ opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              transition={{ duration: 0.18 }}
            >
              <DesktopFrame
                asset={activeView.asset}
                onInspect={() => {
                  onInspect(WORKSPACE_GALLERY, Math.max(0, activeIndex))
                }}
              />
            </motion.div>
          </AnimatePresence>

          <p className="mt-3 px-1 text-xs text-muted-foreground">
            {activeView.asset.caption}
          </p>
        </div>
      </motion.div>
    </section>
  )
}
