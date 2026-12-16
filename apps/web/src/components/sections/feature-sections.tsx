import { Eye } from "@/components/animate-ui/icons/eye"
import { Folder } from "@/components/animate-ui/icons/folder"
import { Globe } from "@/components/animate-ui/icons/globe"
import { Layers } from "@/components/animate-ui/icons/layers"
import { Sparkles } from "@/components/animate-ui/icons/sparkles"
import { Terminal } from "@/components/animate-ui/icons/terminal"
import { SmartphoneIcon } from "@/components/icons/brand-icons"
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
      heading="Persistent agents you can talk to"
      body="Every persistent agent is a BoardUI chat that stays in sync across your Mac, VPS, and iPhone. Pick any model and effort from the live list with search, mention agents on other machines with @, generate images inline, and design new agents with 16 idle eye expressions, shapes, and any color."
      ctaLabel="Explore agents"
      chips={[
        { label: "Agent chat", tab: "agents", tone: "orange", icon: <Terminal size={11} /> },
        { label: "Generative UI", tab: "generative", tone: "fuchsia", icon: <Sparkles size={11} /> },
        { label: "iOS App", tab: "ios", tone: "sky", icon: <SmartphoneIcon className="size-2.5" /> },
      ]}
      views={[
        { id: "chat", label: "Agent chat", asset: DESKTOP_SCREENSHOTS.agent },
        { id: "creator", label: "Agent creator", asset: DESKTOP_SCREENSHOTS.creator },
      ]}
    />
  )
}

export function FeatureGenerativeUi(props: FeatureSectionProps) {
  return (
    <FeatureShowcase
      {...props}
      id="generative-ui"
      heading="Answers that render as real UI"
      body="Agents reply with cards, not walls of text. Charts, stat metrics, tables, maps, weather, questionnaires, carousels, and media render in the chat on Desktop and iPhone. Save any card an agent repeats as a custom component, edit it with a live Light and Dark preview, and turn it off or delete it whenever you like."
      ctaLabel="Explore Generative UI"
      chips={[
        { label: "Generative UI", tab: "generative", tone: "fuchsia", icon: <Sparkles size={11} /> },
        { label: "Agents", tab: "agents", tone: "orange", icon: <Terminal size={11} /> },
      ]}
      views={[
        { id: "cards", label: "Rich cards", asset: DESKTOP_SCREENSHOTS.generative },
        { id: "components", label: "Custom components", asset: DESKTOP_SCREENSHOTS.components },
      ]}
    />
  )
}

export function FeatureApps(props: FeatureSectionProps) {
  return (
    <FeatureShowcase
      {...props}
      id="apps"
      heading="Agents ship apps and widgets"
      body="Agents build self-contained web apps with persistent storage and an optional Rust backend that the daemon builds, runs, and restarts for you. They open in the Apps tab on Desktop and iPhone. The same agents design native Home Screen widgets in small, medium, and large with timers, charts, and interactive buttons."
      ctaLabel="Explore Apps"
      chips={[
        { label: "Apps & Widgets", tab: "apps", tone: "rose", icon: <Folder size={11} /> },
        { label: "iOS App", tab: "ios", tone: "sky", icon: <SmartphoneIcon className="size-2.5" /> },
      ]}
      views={[
        { id: "apps", label: "Mango Apps", asset: DESKTOP_SCREENSHOTS.apps },
        { id: "widgets", label: "Widgets", asset: DESKTOP_SCREENSHOTS.widgets },
      ]}
    />
  )
}

export function FeatureDesign(props: FeatureSectionProps) {
  return (
    <FeatureShowcase
      {...props}
      id="design"
      heading="Review UI journeys on a canvas"
      body="Agents publish real Light and Dark screenshots of the UI they build as journeys, with decision and note nodes, labelled edges, collapsible branches, and a minimap. Pin a numbered comment on a frame or send a bulk review, and it reaches the author agent with the screenshots attached."
      ctaLabel="Explore Design"
      chips={[
        { label: "Design", tab: "design", tone: "amber", icon: <Eye size={11} /> },
        { label: "Agents", tab: "agents", tone: "orange", icon: <Terminal size={11} /> },
      ]}
      views={[{ id: "journey", label: "Journey canvas", asset: DESKTOP_SCREENSHOTS.design }]}
    />
  )
}

export function FeatureTasks(props: FeatureSectionProps) {
  return (
    <FeatureShowcase
      {...props}
      id="tasks"
      heading="One Kanban for every machine"
      body="A single board shows the agents, cards, and scheduled tasks of every connected machine, each tagged with the machine it runs on and its live worker. Every action goes to the card's own machine, and a new task picks where it should run."
      ctaLabel="Explore Tasks"
      chips={[
        { label: "Tasks", tab: "tasks", tone: "violet", icon: <Layers size={11} /> },
        { label: "Agents", tab: "agents", tone: "orange", icon: <Terminal size={11} /> },
      ]}
      views={[{ id: "board", label: "Kanban board", asset: DESKTOP_SCREENSHOTS.tasks }]}
    />
  )
}

export function FeatureBrowser(props: FeatureSectionProps) {
  return (
    <FeatureShowcase
      {...props}
      id="browser"
      heading="A native browser your agents drive"
      body="A native Rust engine drives each agent's browser with element refs, batched actions, reusable flows, network inspection, and page tools. Watch the agent's page stream live beside the chat, then take control of the agent's browser in one click and hand it back."
      ctaLabel="Explore the browser"
      chips={[
        { label: "Agent browser", tab: "browser", tone: "emerald", icon: <Globe size={11} /> },
        { label: "Agents", tab: "agents", tone: "orange", icon: <Terminal size={11} /> },
      ]}
      views={[{ id: "takeover", label: "Take control", asset: DESKTOP_SCREENSHOTS.browser }]}
    />
  )
}
