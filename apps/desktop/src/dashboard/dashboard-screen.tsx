import { HaloTabs, HaloTabsContent, HaloTabsIndicator, HaloTabsList, HaloTabsTrigger } from "@/components/ui/halo-tabs"

import { FilesTab } from "./files-tab"

export function DashboardScreen() {
  return (
    <section className="flex h-full flex-col" data-screen="dashboard">
      <header className="flex h-10 shrink-0 items-center border-b px-4 font-medium" data-tauri-drag-region>
        Dashboard
      </header>
      <HaloTabs className="flex-1" defaultValue="files">
        <HaloTabsList className="px-4">
          <HaloTabsTrigger value="files">Files</HaloTabsTrigger>
          <HaloTabsTrigger value="browser">Browser</HaloTabsTrigger>
          <HaloTabsTrigger value="apps">Apps</HaloTabsTrigger>
          <HaloTabsIndicator />
        </HaloTabsList>
        <HaloTabsContent className="flex flex-1 flex-col" value="files">
          <FilesTab />
        </HaloTabsContent>
        <HaloTabsContent className="p-4 text-muted-foreground" value="browser">
          Needs the display video stream.
        </HaloTabsContent>
        <HaloTabsContent className="p-4 text-muted-foreground" value="apps">
          Needs the display video stream.
        </HaloTabsContent>
      </HaloTabs>
    </section>
  )
}
