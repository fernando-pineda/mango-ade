import { RiChat3Line, RiCommandLine, RiMoonLine, RiSunLine } from "@remixicon/react"

import { AgentChip, useAuthor } from "./agent"
import { designStore, openJourney, setTheme, toggleDrawer, togglePalette } from "./store"
import type { Theme } from "./types"

export function JourneyHeader({ theme, mobile, leading }: { theme: Theme; mobile: boolean; leading?: React.ReactNode }) {
  const journey = designStore.use((state) => state.journey)
  const journeys = designStore.use((state) => state.journeys)
  const open = designStore.use((state) => state.comments.filter((comment) => comment.status === "open").length)
  const drawer = designStore.use((state) => state.drawer)
  const author = useAuthor()
  return (
    <header className="ujr-header" data-design-header="">
      <div className="ujr-title">
        {leading}
        {mobile && journeys !== null && journeys.length > 1 ? (
          <select
            aria-label="Journey"
            className="ujr-control"
            style={{ maxWidth: 170, padding: "0 6px" }}
            value={journey?.id ?? ""}
            onChange={(event) => {
              void openJourney(Number(event.target.value))
            }}
          >
            {journeys.map((item) => (
              <option key={item.id} value={item.id}>
                {item.title}
              </option>
            ))}
          </select>
        ) : (
          <h1>{journey?.title ?? "Mango Design"}</h1>
        )}
        {!mobile && journey?.subtitle != null ? <span>{journey.subtitle}</span> : null}
      </div>
      <div className="ujr-actions">
        {author !== undefined && !mobile ? (
          <span className="ujr-control ujr-pill" data-author-pill="" title="Author agent">
            <AgentChip agent={author} />
          </span>
        ) : null}
        <button aria-label="Quick jump" className="ujr-control is-icon" data-quick-jump="" title="Quick jump (⌘K)" type="button" onClick={() => {
          togglePalette(true)
        }}>
          <RiCommandLine aria-hidden size={16} />
        </button>
        <div aria-label="Screenshot theme" className="ujr-switch" role="group">
          <button aria-label="Light screenshots" aria-pressed={theme === "light"} className="ujr-control is-icon" data-theme-option="light" type="button" onClick={() => {
            setTheme("light")
          }}>
            <RiSunLine aria-hidden className="ujr-sun" size={16} />
          </button>
          <button aria-label="Dark screenshots" aria-pressed={theme === "dark"} className="ujr-control is-icon" data-theme-option="dark" type="button" onClick={() => {
            setTheme("dark")
          }}>
            <RiMoonLine aria-hidden size={16} />
          </button>
        </div>
        <button aria-expanded={drawer} aria-label="Comments" className="ujr-control" data-comments-toggle="" type="button" onClick={() => {
          toggleDrawer()
        }}>
          <RiChat3Line aria-hidden size={16} />
          {open > 0 ? <span className="ujr-badge">{open}</span> : null}
        </button>
      </div>
    </header>
  )
}
