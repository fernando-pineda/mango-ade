import { Heading } from "rift-ds"

import { BellIcon } from "@/components/animate-ui/icons/bell"
import { BlocksIcon } from "@/components/animate-ui/icons/blocks"
import { BotIcon } from "@/components/animate-ui/icons/bot"
import { BrushIcon } from "@/components/animate-ui/icons/brush"
import { CircuitBoardIcon } from "@/components/animate-ui/icons/circuit-board"
import { CloudDownloadIcon } from "@/components/animate-ui/icons/cloud-download"
import { GaugeIcon } from "@/components/animate-ui/icons/gauge"
import { LayersIcon } from "@/components/animate-ui/icons/layers"
import { PhoneIcon } from "@/bots/call-icons"
import { MicIcon } from "@/components/animate-ui/icons/mic"
import { SparklesIcon } from "@/components/animate-ui/icons/sparkles"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import type { Icon } from "@/mods/api"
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

const SECTIONS = [
  { id: "appearance", title: "Appearance", icon: BrushIcon },
  { id: "skill", title: "Skill", icon: SparklesIcon },
  { id: "machines", title: "Machines", icon: CircuitBoardIcon },
  { id: "agents", title: "Agents", icon: BotIcon },
  { id: "providers", title: "Providers", icon: LayersIcon },
  { id: "voice", title: "Voice", icon: PhoneIcon },
  { id: "dictation", title: "Dictation", icon: MicIcon },
  { id: "notifications", title: "Notifications", icon: BellIcon },
  { id: "updates", title: "Updates", icon: CloudDownloadIcon },
  { id: "usage", title: "Usage", icon: GaugeIcon },
  { id: "mods", title: "Mods", icon: BlocksIcon },
] as const satisfies readonly { id: SettingsSection; title: string; icon: Icon }[]

export function SettingsScreen() {
  const [settings, reload] = useSettings()
  const section = settingsSectionStore.use((current) => current)
  return (
    <section className="flex h-full flex-col" data-screen="settings">
      <header className="flex h-10 shrink-0 items-center border-b px-4" data-tauri-drag-region>
        <Heading level={1} tier="heading-3">
          Settings
        </Heading>
      </header>
      <Tabs
        className="min-h-0 flex-1 overflow-y-auto p-4"
        value={section}
        onValueChange={(value: string) => {
          const picked = SECTIONS.find((candidate) => candidate.id === value)
          if (picked) settingsSectionStore.set(picked.id)
        }}
      >
        <TabsList>
          {SECTIONS.map((section) => (
            <TabsTrigger key={section.id} data-settings-section={section.id} value={section.id}>
              <section.icon size={14} />
              {section.title}
            </TabsTrigger>
          ))}
        </TabsList>
        {settings ? (
          <>
            <TabsContent value="appearance">
              <AppearanceSection />
            </TabsContent>
            <TabsContent value="skill">
              <SkillSection settings={settings} onSaved={reload} />
            </TabsContent>
            <TabsContent value="machines">
              <MachinesSection settings={settings} onSaved={reload} />
            </TabsContent>
            <TabsContent value="agents">
              <AgentsSection />
            </TabsContent>
            <TabsContent value="providers">
              <ProvidersSection />
            </TabsContent>
            <TabsContent value="voice">
              <VoiceSection />
            </TabsContent>
            <TabsContent value="dictation">
              <DictationSection />
            </TabsContent>
            <TabsContent value="notifications">
              <NotificationsSection />
            </TabsContent>
            <TabsContent value="updates">
              <UpdatesSection settings={settings} />
            </TabsContent>
            <TabsContent value="usage">
              <UsageSection />
            </TabsContent>
            <TabsContent value="mods">
              <ModsSection />
            </TabsContent>
          </>
        ) : null}
      </Tabs>
    </section>
  )
}
