import { Globe } from "@/components/animate-ui/icons/globe"
import { Layers } from "@/components/animate-ui/icons/layers"
import { Terminal } from "@/components/animate-ui/icons/terminal"
import { SmartphoneIcon, SunIcon } from "@/components/icons/brand-icons"
import { FeatureShowcase } from "@/components/sections/feature-showcase"
import { DESKTOP_SCREENSHOTS, type HeroTabId, type ScreenshotAsset } from "@/data/homepage"

interface FeatureSectionProps {
  readonly onInspectTab: (tab: HeroTabId) => void
  readonly onInspect: (items: readonly ScreenshotAsset[], index?: number) => void
}

export function FeatureAgents(props: FeatureSectionProps) {
  return (
    <FeatureShowcase
      {...props}
      id="workspace"
      heading="Persistent agents that run the team"
      body="Each persistent agent keeps its own terminal, spawns workers into isolated worktrees, and gathers them under its animated avatar. Split panes and light or dark themes keep every terminal readable."
      ctaLabel="Explore agents"
      chips={[
        { label: "Agents", tab: "agents", tone: "orange", icon: <Terminal size={11} /> },
        { label: "Light & Dark", tab: "themes", tone: "amber", icon: <SunIcon className="size-2.5" /> },
        { label: "iOS App", tab: "ios", tone: "sky", icon: <SmartphoneIcon className="size-2.5" /> },
      ]}
      views={[
        { id: "agent", label: "Orchestrator agent", asset: DESKTOP_SCREENSHOTS.agent },
        { id: "split", label: "Split panes", asset: DESKTOP_SCREENSHOTS.split },
        { id: "light", label: "Light theme", asset: DESKTOP_SCREENSHOTS.splitLight },
        { id: "settings", label: "Settings", asset: DESKTOP_SCREENSHOTS.settings },
      ]}
    />
  )
}

export function FeatureTasks(props: FeatureSectionProps) {
  return (
    <FeatureShowcase
      {...props}
      id="tasks"
      heading="A Kanban your agents keep up to date"
      body="Agents create tasks and assign a live worker to every card. Work moves from Backlog to In Progress, Review, and Done, and each agent's scheduled tasks run on their own in the same view."
      ctaLabel="Explore Tasks"
      chips={[
        { label: "Tasks Kanban", tab: "tasks", tone: "violet", icon: <Layers size={11} /> },
        { label: "Agents", tab: "agents", tone: "orange", icon: <Terminal size={11} /> },
      ]}
      views={[
        { id: "board", label: "Kanban board", asset: DESKTOP_SCREENSHOTS.tasks },
        { id: "board-light", label: "Kanban · Light", asset: DESKTOP_SCREENSHOTS.tasksLight },
      ]}
    />
  )
}

export function FeatureBrowser(props: FeatureSectionProps) {
  return (
    <FeatureShowcase
      {...props}
      id="browser"
      heading="Watch your agent browse, take over in one click"
      body="A floating browser window sits beside every persistent agent and streams its page live. Open it full size and take control whenever the agent needs a hand, then give it back."
      ctaLabel="Explore the browser"
      chips={[
        { label: "Agent browser", tab: "browser", tone: "emerald", icon: <Globe size={11} /> },
        { label: "Agents", tab: "agents", tone: "orange", icon: <Terminal size={11} /> },
      ]}
      views={[
        { id: "pip", label: "Floating browser", asset: DESKTOP_SCREENSHOTS.agent },
        { id: "takeover", label: "Take control", asset: DESKTOP_SCREENSHOTS.browser },
      ]}
    />
  )
}
