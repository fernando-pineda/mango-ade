import type { ReactNode } from "react"
import { AnimatePresence, motion } from "motion/react"
import { Eye } from "@/components/animate-ui/icons/eye"
import { Folder } from "@/components/animate-ui/icons/folder"
import { Globe } from "@/components/animate-ui/icons/globe"
import { Layers } from "@/components/animate-ui/icons/layers"
import { Sparkles } from "@/components/animate-ui/icons/sparkles"
import { Terminal } from "@/components/animate-ui/icons/terminal"
import { SmartphoneIcon } from "@/components/icons/brand-icons"
import { DesktopFrame, PhoneFrame } from "@/components/ui/device-frames"
import { FeatureBadge } from "@/components/ui/feature-badge"
import {
  DESKTOP_SCREENSHOTS,
  IOS_SCREENS,
  IOS_SCREENSHOTS,
  type BadgeTone,
  type HeroTabId,
  type ScreenshotAsset,
} from "@/data/homepage"
import { cn } from "@/lib/cn"

interface HeroTabSpec {
  readonly id: HeroTabId
  readonly label: string
  readonly tone: BadgeTone
  readonly icon: ReactNode
  readonly desktop?: ScreenshotAsset
  readonly companionIos: ScreenshotAsset
}

const DEFAULT_HERO_TAB: HeroTabSpec = {
  id: "agents",
  label: "Agent Chat",
  tone: "orange",
  icon: <Terminal size={12} />,
  desktop: DESKTOP_SCREENSHOTS.agent,
  companionIos: IOS_SCREENS.agent,
}

const HERO_TABS: readonly HeroTabSpec[] = [
  DEFAULT_HERO_TAB,
  {
    id: "generative",
    label: "Generative UI",
    tone: "fuchsia",
    icon: <Sparkles size={12} />,
    desktop: DESKTOP_SCREENSHOTS.generative,
    companionIos: IOS_SCREENS.generative,
  },
  {
    id: "apps",
    label: "Apps & Widgets",
    tone: "rose",
    icon: <Folder size={12} />,
    desktop: DESKTOP_SCREENSHOTS.apps,
    companionIos: IOS_SCREENS.apps,
  },
  {
    id: "design",
    label: "Design",
    tone: "amber",
    icon: <Eye size={12} />,
    desktop: DESKTOP_SCREENSHOTS.design,
    companionIos: IOS_SCREENS.widgets,
  },
  {
    id: "tasks",
    label: "Tasks",
    tone: "violet",
    icon: <Layers size={12} />,
    desktop: DESKTOP_SCREENSHOTS.tasks,
    companionIos: IOS_SCREENS.tasks,
  },
  {
    id: "browser",
    label: "Agent Browser",
    tone: "emerald",
    icon: <Globe size={12} />,
    desktop: DESKTOP_SCREENSHOTS.browser,
    companionIos: IOS_SCREENS.agent,
  },
  {
    id: "ios",
    label: "iOS App",
    tone: "sky",
    icon: <SmartphoneIcon className="size-3" />,
    companionIos: IOS_SCREENS.agent,
  },
]

const DESKTOP_GALLERY: readonly ScreenshotAsset[] = [
  DESKTOP_SCREENSHOTS.agent,
  DESKTOP_SCREENSHOTS.generative,
  DESKTOP_SCREENSHOTS.apps,
  DESKTOP_SCREENSHOTS.design,
  DESKTOP_SCREENSHOTS.tasks,
  DESKTOP_SCREENSHOTS.browser,
]

const IOS_HERO_TRIO: readonly ScreenshotAsset[] = [
  IOS_SCREENS.agent,
  IOS_SCREENS.generative,
  IOS_SCREENS.widgets,
]

interface HeroWorkspaceDemoProps {
  readonly activeTab: HeroTabId
  readonly onSelectTab: (tab: HeroTabId) => void
  readonly onInspect: (items: readonly ScreenshotAsset[], index?: number) => void
}

export function HeroWorkspaceDemo({
  activeTab,
  onSelectTab,
  onInspect,
}: HeroWorkspaceDemoProps) {
  const current = HERO_TABS.find((t) => t.id === activeTab) ?? DEFAULT_HERO_TAB
  const desktopAsset = current.desktop
  const desktopIndex = desktopAsset
    ? DESKTOP_GALLERY.findIndex((item) => item.id === desktopAsset.id)
    : 0

  return (
    <motion.div
      id="workspace-demo"
      initial={{ opacity: 0, y: 20 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.55, delay: 0.16, ease: [0.22, 1, 0.36, 1] }}
      className="mx-auto mt-10 w-full max-w-7xl px-5 sm:mt-14 sm:px-8"
    >
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div
          role="tablist"
          aria-label="Mango real app views"
          className="flex flex-wrap items-center gap-1.5"
        >
          {HERO_TABS.map((tab) => {
            const active = activeTab === tab.id
            return (
              <button
                key={tab.id}
                role="tab"
                type="button"
                aria-selected={active}
                onClick={() => {
                  onSelectTab(tab.id)
                }}
                className={cn(
                  "relative flex cursor-pointer items-center gap-2 rounded-full px-3.5 py-1.5 text-xs font-medium transition-colors",
                  active
                    ? "text-foreground"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {active ? (
                  <motion.span
                    layoutId="hero-tab-pill"
                    transition={{ type: "spring", stiffness: 460, damping: 36 }}
                    className="absolute inset-0 rounded-full bg-card shadow-(--custom-shadow) ring-1 ring-border/70"
                  />
                ) : null}
                <span className="relative z-10 flex items-center gap-2">
                  <FeatureBadge tone={tab.tone} className="size-4">
                    {tab.icon}
                  </FeatureBadge>
                  <span>{tab.label}</span>
                </span>
              </button>
            )
          })}
        </div>

        <button
          type="button"
          onClick={() => {
            if (desktopAsset) {
              onInspect(DESKTOP_GALLERY, Math.max(0, desktopIndex))
            } else {
              onInspect(IOS_SCREENSHOTS, 0)
            }
          }}
          className="hidden cursor-pointer items-center gap-1.5 rounded-full border border-border/70 bg-card/80 px-3 py-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground sm:inline-flex"
        >
          <Eye size={13} />
          <span>Inspect full size</span>
        </button>
      </div>

      <div className="relative rounded-3xl bg-muted/45 p-2.5 shadow-(--custom-shadow) ring-1 ring-border/60 sm:p-4">
        <AnimatePresence mode="wait" initial={false}>
          {desktopAsset ? (
            <motion.div
              key={desktopAsset.id}
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -6 }}
              transition={{ duration: 0.2, ease: "easeOut" }}
              className="relative"
            >
              <DesktopFrame
                asset={desktopAsset}
                priority={activeTab === "agents"}
                onInspect={(asset) => {
                  const idx = DESKTOP_GALLERY.findIndex((item) => item.id === asset.id)
                  onInspect(DESKTOP_GALLERY, Math.max(0, idx))
                }}
              />

              <div className="hidden md:block md:absolute md:-right-2 md:-bottom-4 md:z-20 md:w-[172px] lg:w-[205px] xl:w-[232px]">
                <PhoneFrame
                  asset={current.companionIos}
                  priority={activeTab === "agents"}
                  onInspect={(asset) => {
                    const idx = IOS_SCREENSHOTS.findIndex((item) => item.id === asset.id)
                    onInspect(IOS_SCREENSHOTS, Math.max(0, idx))
                  }}
                />
                <button
                  type="button"
                  onClick={() => {
                    onSelectTab("ios")
                  }}
                  className="mt-2 ml-auto flex cursor-pointer items-center gap-1.5 rounded-full bg-card/95 px-2.5 py-1 text-[11px] font-medium text-foreground shadow-md ring-1 ring-border/70 backdrop-blur-md transition-colors hover:bg-card"
                >
                  <SmartphoneIcon className="size-3 text-sky-500" />
                  <span>Mango iOS · {current.companionIos.title}</span>
                </button>
              </div>

              <div className="mt-3 flex items-center gap-3 rounded-2xl bg-card/85 p-3 ring-1 ring-border/60 md:hidden">
                <div className="w-16 shrink-0">
                  <PhoneFrame
                    asset={current.companionIos}
                    priority={activeTab === "agents"}
                    onInspect={(asset) => {
                      const idx = IOS_SCREENSHOTS.findIndex((item) => item.id === asset.id)
                      onInspect(IOS_SCREENSHOTS, Math.max(0, idx))
                    }}
                  />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                    <SmartphoneIcon className="size-3.5 text-sky-500" />
                    <span>Mango for iOS</span>
                  </div>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    {current.companionIos.title} · {current.companionIos.subtitle}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    onSelectTab("ios")
                  }}
                  className="shrink-0 cursor-pointer rounded-full bg-secondary px-3 py-1.5 text-xs font-medium text-secondary-foreground"
                >
                  All iOS
                </button>
              </div>
            </motion.div>
          ) : (
            <motion.div
              key="hero-ios-trio"
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -6 }}
              transition={{ duration: 0.2, ease: "easeOut" }}
              className="rounded-2xl bg-[#0d0d0d] px-4 py-7 ring-1 ring-white/10 sm:px-8 sm:py-10"
            >
              <div className="grid grid-cols-1 items-start justify-items-center gap-6 sm:grid-cols-3 sm:gap-5 lg:gap-8">
                {IOS_HERO_TRIO.map((screen, idx) => (
                  <div
                    key={screen.id}
                    className="flex w-full max-w-[240px] flex-col items-center"
                  >
                    <PhoneFrame
                      asset={screen}
                      onInspect={() => {
                        onInspect(IOS_SCREENSHOTS, idx)
                      }}
                    />
                    <p className="mt-3 text-center text-xs font-medium text-neutral-100">
                      {screen.title}
                    </p>
                    <p className="mt-0.5 text-center font-mono text-[11px] text-neutral-400">
                      {screen.subtitle}
                    </p>
                  </div>
                ))}
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 px-1.5 pb-0.5 md:pr-56 lg:pr-64">
          <div className="min-w-0">
            <p className="text-xs font-medium text-foreground">
              {desktopAsset
                ? desktopAsset.title
                : "Native Mango iOS app with agent chat, Generative UI, Mango Apps, widgets, and the unified Tasks board"}
            </p>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {desktopAsset
                ? desktopAsset.caption
                : "Connected directly to your VPS and Mac over Tailscale QUIC with zero port forwarding."}
            </p>
          </div>
          <span className="font-mono text-[11px] text-muted-foreground">
            {desktopAsset ? desktopAsset.subtitle : "1206×2622 Retina"}
          </span>
        </div>
      </div>
    </motion.div>
  )
}
