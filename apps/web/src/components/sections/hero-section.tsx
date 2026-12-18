import { motion } from "motion/react"
import { PlayIcon } from "@/components/icons/brand-icons"
import { HeroWorkspaceDemo } from "@/components/sections/hero-workspace-demo"
import { CopyInstallButton, PillLink } from "@/components/ui/pill-button"
import { RELEASES_URL, type HeroTabId, type ScreenshotAsset } from "@/data/homepage"

interface HeroSectionProps {
  readonly activeTab: HeroTabId
  readonly onSelectTab: (tab: HeroTabId) => void
  readonly onInspect: (items: readonly ScreenshotAsset[], index?: number) => void
}

export function HeroSection({
  activeTab,
  onSelectTab,
  onInspect,
}: HeroSectionProps) {
  return (
    <section id="top" className="relative isolate w-full overflow-x-clip pt-10">
      <div className="mx-auto flex max-w-7xl items-end justify-between gap-8 px-5 sm:px-8">
        <div className="flex flex-col">
          <motion.h1
            initial={{ opacity: 0, y: 12, filter: "blur(6px)" }}
            animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
            transition={{ duration: 0.5, ease: [0.22, 1, 0.36, 1] }}
            className="font-display mt-10 text-4xl font-[450] tracking-tight text-balance sm:mt-16 md:text-5xl"
          >
            Run every agent from one workspace
          </motion.h1>

          <motion.p
            initial={{ opacity: 0, y: 12, filter: "blur(4px)" }}
            animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
            transition={{ duration: 0.5, delay: 0.08, ease: [0.22, 1, 0.36, 1] }}
            className="mt-6 max-w-md text-lg text-muted-foreground text-pretty"
          >
            Mango 2.7 brings persistent agent chats with Generative UI, Mango Apps and widgets, a UI review canvas, one Tasks board for every machine, and a native agent browser to your Mac, VPS, and iPhone.
          </motion.p>

          <motion.div
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.45, delay: 0.14, ease: [0.22, 1, 0.36, 1] }}
            className="mt-8 flex flex-wrap items-center gap-3"
          >
            <CopyInstallButton />
            <PillLink href={RELEASES_URL} variant="secondary" size="md" external>
              Download macOS
            </PillLink>
            <PillLink href="#meet-mango" variant="ghost" size="md">
              <PlayIcon className="size-3.5" />
              Watch Meet Mango
            </PillLink>
          </motion.div>
        </div>

        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: 0.5, delay: 0.2 }}
          className="hidden items-center gap-3 pb-1.5 text-xs text-muted-foreground lg:flex"
        >
          <span className="h-4 w-px bg-border" />
          <span>Built for</span>
          <span className="inline-flex items-center gap-1.5 font-display text-sm font-semibold tracking-tight text-foreground">
            <span>macOS</span>
            <span className="rounded border border-border/80 px-1.5 py-0.5 font-mono text-[10px] font-medium text-muted-foreground">
              VPS · iOS
            </span>
          </span>
        </motion.div>
      </div>

      <HeroWorkspaceDemo
        activeTab={activeTab}
        onSelectTab={onSelectTab}
        onInspect={onInspect}
      />
    </section>
  )
}
