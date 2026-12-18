import { Dialog as DialogPrimitive } from "@base-ui/react/dialog"
import {
  RiApps2Line,
  RiCloseLine,
  RiCpuLine,
  RiCursorLine,
  RiDashboard3Line,
  RiDownloadCloud2Line,
  RiLayoutMasonryLine,
  RiNotification3Line,
  RiPaletteLine,
  RiSparkling2Line,
  RiStackLine,
  RiVoiceprintLine,
  type RemixiconComponentType,
} from "@remixicon/react"

import { ScrollFade, useScrollFade } from "@/components/foundations/scroll-fade/scroll-fade"
import type { Settings } from "@/lib/ipc"
import { settingsSectionStore, type SettingsSection } from "@/state/view"
import { cx } from "@/utils/cx"

import { AppearanceSection } from "./appearance-section"
import { GenerativeUiSection } from "./generative-ui-section"
import { LiveControlSection } from "./live-control-section"
import { MachinesSection } from "./machines-section"
import { ModsSection } from "./mods-section"
import { NotificationsSection } from "./notifications-section"
import { ProvidersSection } from "./providers-section"
import { SkillSection } from "./skill-section"
import { UpdatesSection } from "./updates-section"
import { UsageSection } from "./usage-section"
import { useSettings } from "./use-settings"
import { VoiceSection } from "./voice-section"

type Entry = { id: SettingsSection; title: string; icon: RemixiconComponentType }

const GROUPS: readonly { label: string; items: readonly Entry[] }[] = [
  {
    label: "General",
    items: [
      { id: "appearance", title: "Appearance", icon: RiPaletteLine },
      { id: "notifications", title: "Notifications", icon: RiNotification3Line },
      { id: "updates", title: "Updates", icon: RiDownloadCloud2Line },
      { id: "usage", title: "Usage", icon: RiDashboard3Line },
    ],
  },
  {
    label: "Connections",
    items: [
      { id: "machines", title: "Machines", icon: RiCpuLine },
      { id: "providers", title: "Providers", icon: RiStackLine },
      { id: "voice", title: "Voice Mode", icon: RiVoiceprintLine },
    ],
  },
  {
    label: "Customize",
    items: [
      { id: "skill", title: "Skill", icon: RiSparkling2Line },
      { id: "generative-ui", title: "Generative UI", icon: RiLayoutMasonryLine },
      { id: "live-control", title: "Live Control", icon: RiCursorLine },
      { id: "mods", title: "Mods", icon: RiApps2Line },
    ],
  },
]

function titleOf(section: SettingsSection): string {
  return GROUPS.flatMap((group) => group.items).find((item) => item.id === section)?.title ?? ""
}

function SectionBody({ section, settings, reload }: { section: SettingsSection; settings: Settings; reload: () => void }) {
  switch (section) {
    case "appearance":
      return <AppearanceSection />
    case "skill":
      return <SkillSection settings={settings} onSaved={reload} />
    case "generative-ui":
      return <GenerativeUiSection />
    case "machines":
      return <MachinesSection settings={settings} onSaved={reload} />
    case "providers":
      return <ProvidersSection />
    case "notifications":
      return <NotificationsSection />
    case "updates":
      return <UpdatesSection settings={settings} />
    case "usage":
      return <UsageSection />
    case "mods":
      return <ModsSection />
    case "live-control":
      return <LiveControlSection />
    case "voice":
      return <VoiceSection />
  }
}

function SettingsPanel({ onClose }: { onClose: () => void }) {
  const [settings, reload] = useSettings()
  const section = settingsSectionStore.use((current) => current)
  const fade = useScrollFade()
  return (
    <>
      <nav
        aria-label="Settings sections"
        className="flex w-14 shrink-0 flex-col gap-5 overflow-y-auto border-e border-separator-border bg-background-secondary-default p-2.5 sm:w-48 lg:w-60"
      >
        {GROUPS.map((group) => (
          <div key={group.label} className="flex w-full flex-col gap-1.5 pt-1">
            <span className="hidden ps-2 text-body-medium text-text-secondary sm:block">{group.label}</span>
            <div className="flex w-full flex-col gap-1">
              {group.items.map((item) => {
                const selected = item.id === section
                return (
                  <button
                    key={item.id}
                    aria-current={selected ? "page" : undefined}
                    aria-label={item.title}
                    className={cx(
                      "flex w-full cursor-pointer items-center gap-2 rounded-2lg p-2 text-start outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-border-focus-ring",
                      selected ? "bg-background-secondary-hover" : "hover:bg-background-secondary-hover/60",
                    )}
                    data-settings-section={item.id}
                    title={item.title}
                    type="button"
                    onClick={() => {
                      settingsSectionStore.set(item.id)
                      fade.reset()
                    }}
                  >
                    <item.icon aria-hidden className="size-5 shrink-0 text-foreground-icon-secondary" />
                    <span className={cx("hidden truncate text-body-medium sm:block", selected ? "text-text-primary" : "text-text-secondary")}>
                      {item.title}
                    </span>
                  </button>
                )
              })}
            </div>
          </div>
        ))}
      </nav>
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex shrink-0 items-center justify-between px-4 pt-8 pb-3 sm:px-8">
          <DialogPrimitive.Title className="text-title-3-medium text-text-primary">{titleOf(section)}</DialogPrimitive.Title>
          <button
            aria-label="Close settings"
            className="flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-full bg-background-tertiary-default text-foreground-icon-secondary outline-none transition-colors duration-150 hover:bg-background-tertiary-hover focus-visible:ring-2 focus-visible:ring-border-focus-ring"
            type="button"
            onClick={onClose}
          >
            <RiCloseLine aria-hidden className="size-4" />
          </button>
        </div>
        <div className="relative min-h-0 flex-1">
          <div key={section} className="h-full overflow-y-auto px-4 pb-8 sm:px-8" onScroll={fade.onScroll}>
            {settings ? <SectionBody reload={reload} section={section} settings={settings} /> : null}
          </div>
          <ScrollFade progress={fade.progress} surfaceClassName="from-background-full" />
        </div>
      </div>
    </>
  )
}

export function SettingsModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <DialogPrimitive.Root
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose()
      }}
    >
      <DialogPrimitive.Portal>
        <DialogPrimitive.Backdrop className="fixed inset-0 z-100 bg-black/70 transition-opacity duration-300 ease-out data-[ending-style]:opacity-0 data-[starting-style]:opacity-0" />
        <DialogPrimitive.Viewport className="fixed inset-0 z-100 flex items-center justify-center p-4">
          <DialogPrimitive.Popup
            aria-label="Settings"
            className="relative flex h-[614px] max-h-[calc(100dvh-32px)] w-[871px] max-w-[calc(100vw-32px)] transform-gpu overflow-clip rounded-3xl bg-background-full text-text-primary shadow-xs outline-none transition-[opacity,scale,filter] duration-300 ease-[cubic-bezier(0.32,0.72,0,1)] data-[ending-style]:scale-[0.85] data-[ending-style]:opacity-0 data-[ending-style]:blur-[4px] data-[starting-style]:scale-[0.85] data-[starting-style]:opacity-0 data-[starting-style]:blur-[4px] border border-separator-border"
            data-screen="settings"
          >
            <SettingsPanel onClose={onClose} />
          </DialogPrimitive.Popup>
        </DialogPrimitive.Viewport>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}
