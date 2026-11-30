import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { settingsSectionStore, type SettingsSection } from "@/state/view"

import { AgentsSection } from "./agents-section"
import { MachinesSection } from "./machines-section"
import { ModsSection } from "./mods-section"
import { NotificationsSection } from "./notifications-section"
import { SkillSection } from "./skill-section"
import { UpdatesSection } from "./updates-section"
import { useSettings } from "./use-settings"

const SECTIONS = [
  { id: "skill", title: "Skill" },
  { id: "machines", title: "Machines" },
  { id: "agents", title: "Agents" },
  { id: "notifications", title: "Notifications" },
  { id: "updates", title: "Updates" },
  { id: "mods", title: "Mods" },
] as const satisfies readonly { id: SettingsSection; title: string }[]

export function SettingsScreen() {
  const [settings, reload] = useSettings()
  const section = settingsSectionStore.use((current) => current)
  return (
    <section className="flex h-full flex-col" data-screen="settings">
      <header className="flex h-10 shrink-0 items-center border-b px-4 font-medium" data-tauri-drag-region>
        Settings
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
              {section.title}
            </TabsTrigger>
          ))}
        </TabsList>
        {settings ? (
          <>
            <TabsContent value="skill">
              <SkillSection settings={settings} onSaved={reload} />
            </TabsContent>
            <TabsContent value="machines">
              <MachinesSection settings={settings} onSaved={reload} />
            </TabsContent>
            <TabsContent value="agents">
              <AgentsSection />
            </TabsContent>
            <TabsContent value="notifications">
              <NotificationsSection />
            </TabsContent>
            <TabsContent value="updates">
              <UpdatesSection settings={settings} />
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
