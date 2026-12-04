import { Heading, SideNav } from "rift-ds"

import type { Settings } from "@/lib/ipc"
import { settingsSectionStore, type SettingsSection } from "@/state/view"

import { AgentsSection } from "./agents-section"
import { AppearanceSection } from "./appearance-section"
import { DictationSection } from "./dictation-section"
import { MachinesSection } from "./machines-section"
import { ModsSection } from "./mods-section"
import { NotificationsSection } from "./notifications-section"
import { ProvidersSection } from "./providers-section"
import { SkillSection } from "./skill-section"
import { UpdatesSection } from "./updates-section"
import { UsageSection } from "./usage-section"
import { useSettings } from "./use-settings"
import { VoiceSection } from "./voice-section"

type Render = (settings: Settings, reload: () => void) => React.ReactNode

const SECTIONS = [
  { id: "appearance", title: "Appearance", icon: "brush", render: () => <AppearanceSection /> },
  { id: "skill", title: "Skill", icon: "auto_awesome", render: (settings, reload) => <SkillSection settings={settings} onSaved={reload} /> },
  { id: "machines", title: "Machines", icon: "developer_board", render: (settings, reload) => <MachinesSection settings={settings} onSaved={reload} /> },
  { id: "agents", title: "Agents", icon: "smart_toy", render: () => <AgentsSection /> },
  { id: "providers", title: "Providers", icon: "layers", render: () => <ProvidersSection /> },
  { id: "voice", title: "Voice", icon: "call", render: () => <VoiceSection /> },
  { id: "dictation", title: "Dictation", icon: "mic", render: () => <DictationSection /> },
  { id: "notifications", title: "Notifications", icon: "notifications", render: () => <NotificationsSection /> },
  { id: "updates", title: "Updates", icon: "cloud_download", render: (settings) => <UpdatesSection settings={settings} /> },
  { id: "usage", title: "Usage", icon: "speed", render: () => <UsageSection /> },
  { id: "mods", title: "Mods", icon: "extension", render: () => <ModsSection /> },
] as const satisfies readonly { id: SettingsSection; title: string; icon: string; render: Render }[]

function SectionLink({ href, ...props }: React.ComponentProps<"a"> & { href: string }) {
  return <a data-settings-section={href.slice(1)} href={href} {...props} />
}

export function SettingsScreen() {
  const [settings, reload] = useSettings()
  const section = settingsSectionStore.use((current) => current)
  const shown = SECTIONS.find((candidate) => candidate.id === section)
  return (
    <section className="flex h-full flex-col" data-screen="settings">
      <header className="flex h-10 shrink-0 items-center border-b px-4" data-tauri-drag-region>
        <Heading level={1} tier="heading-3">
          Settings
        </Heading>
      </header>
      <div className="flex min-h-0 flex-1">
        <nav aria-label="Settings sections" className="flex w-52 shrink-0 flex-col p-2">
          <SideNav
            scrollable
            currentHref={`#${section}`}
            items={SECTIONS.map(({ id, title, icon }) => ({ id, label: title, href: `#${id}`, icon }))}
            linkComponent={SectionLink}
            size="compact"
            onNavigate={(item, event) => {
              event.preventDefault()
              const picked = SECTIONS.find((candidate) => candidate.id === item.id)
              if (picked) settingsSectionStore.set(picked.id)
            }}
          />
        </nav>
        <div className="min-h-0 flex-1 overflow-y-auto p-4">{settings && shown ? shown.render(settings, reload) : null}</div>
      </div>
    </section>
  )
}
