import { RiArrowDownSLine, RiCheckLine, RiCloseLine, RiExpandDiagonalLine } from "@remixicon/react"
import { memo, useState } from "react"

import type { PlaceId } from "@/lib/ipc"

import { assetUrl } from "./ipc"
import { setBranch, setDetail } from "./store"
import { connectorPath, platformOf, screenOf, variantFor, type View } from "./view"
import type { Journey, JourneyNode, Theme } from "./types"

export function Edges({ view }: { view: View }) {
  return (
    <svg aria-hidden className="ujr-edges" height={view.height} viewBox={`0 0 ${String(view.width)} ${String(view.height)}`} width={view.width}>
      <defs>
        {(["neutral", "error"] as const).map((tone) => (
          <marker key={tone} id={`ujr-arrow-${tone}`} markerHeight={8.8} markerUnits="userSpaceOnUse" markerWidth={8.8} orient="auto" refX={6} refY={4} viewBox="0 0 8 8">
            <path className={`ujr-arrow${tone === "error" ? " is-error" : ""}`} d="M 2 0 L 6 4 L 2 8" />
          </marker>
        ))}
      </defs>
      {view.edges.map((edge, index) => (
        <path
          key={`${edge.from}-${edge.to}-${String(index)}`}
          className={`ujr-edge${edge.tone === "error" ? " is-error" : ""}`}
          d={connectorPath(edge.points)}
          data-edge={`${edge.from}>${edge.to}`}
          markerEnd={`url(#ujr-arrow-${edge.tone})`}
        />
      ))}
    </svg>
  )
}

export function EdgeLabels({ view }: { view: View }) {
  return view.edges.map((edge, index) =>
    edge.label === null || edge.labelAt === null ? null : (
      <span key={`${edge.from}-${edge.to}-${String(index)}`} className="ujr-edge-label" style={{ left: edge.labelAt[0], top: edge.labelAt[1] }}>
        {edge.label}
      </span>
    ),
  )
}

export function Regions({ view }: { view: View }) {
  return view.regions.map(({ branch, rect, screens }) => (
    <section key={branch.id} aria-label={branch.title} className="ujr-region" data-branch={branch.id} style={{ left: rect.x, top: rect.y, width: rect.width, height: rect.height }}>
      <div className="ujr-region-bar">
        <span className="ujr-region-title">
          {branch.title}
          <span>{screens > 0 ? `${String(screens)} ${screens === 1 ? "screen" : "screens"}` : `${String(branch.nodes.length)} items`}</span>
        </span>
        <button
          aria-label={`Collapse ${branch.title}`}
          className="ujr-control"
          data-ujr-ui=""
          title={`Collapse ${branch.title}`}
          type="button"
          onClick={() => {
            setBranch(branch.id, false)
          }}
        >
          <RiCloseLine aria-hidden size={14} />
        </button>
      </div>
    </section>
  ))
}

type ScreenProps = {
  place: PlaceId
  journey: Journey
  node: JourneyNode
  theme: Theme
  selected: boolean
  expanded: ReadonlySet<string>
  fresh: boolean
  children?: React.ReactNode
}

function ScreenCard({ place, journey, node, theme, selected, expanded, fresh, children }: ScreenProps) {
  const screen = screenOf(journey, node)
  const shown = screen === undefined ? null : variantFor(screen, theme)
  const [loaded, setLoaded] = useState<string | null>(null)
  const branches = journey.branches.filter((branch) => branch.from === node.id)
  const platform = screen === undefined ? journey.platform : platformOf(screen, journey.platform)
  const url = shown === null ? null : assetUrl(place, journey.id, shown.variant.assetId)
  return (
    <article className={`ujr-node${fresh ? " is-new" : ""}`} data-node={node.id} style={{ left: node.x, top: node.y, width: node.width }}>
      <h2 className="ujr-screen-title">{node.title}</h2>
      <p className="ujr-screen-state">
        {node.subtitle ?? node.state ?? ""}
        {screen?.historical === true ? ` · ${screen.versionLabel ?? "previous version"}` : ""}
      </p>
      <div className="ujr-frame" data-frame={node.id}>
        <div
          aria-label={`${node.title} frame`}
          aria-pressed={selected}
          className={`ujr-shot${selected ? " is-selected" : ""}`}
          data-platform={platform}
          data-shot={node.id}
          role="button"
          style={shown === null ? { aspectRatio: platform === "mobile" ? "9 / 19.5" : "16 / 10" } : { aspectRatio: `${String(shown.variant.width)} / ${String(shown.variant.height)}` }}
          tabIndex={0}
        >
          {url === null ? null : (
            <img
              alt={`${node.title}, ${shown?.theme ?? theme} theme`}
              data-loading={loaded === url ? undefined : ""}
              decoding="async"
              draggable={false}
              height={shown?.variant.height}
              src={url}
              width={shown?.variant.width}
              onLoad={() => {
                setLoaded(url)
              }}
            />
          )}
          {shown?.missing === true ? <span className="ujr-missing">No {theme} capture</span> : null}
          {branches.map((branch) =>
            branch.hotspot === null ? null : (
              <span
                key={branch.id}
                className="ujr-hotspot"
                style={{ left: `${String(branch.hotspot[0])}%`, top: `${String(branch.hotspot[1])}%`, width: `${String(branch.hotspot[2])}%`, height: `${String(branch.hotspot[3])}%` }}
              />
            ),
          )}
        </div>
        {selected ? (
          <span aria-hidden className="ujr-check">
            <RiCheckLine />
          </span>
        ) : null}
        <button
          aria-label={`Enlarge ${node.title}`}
          className="ujr-inspect"
          data-ujr-ui=""
          type="button"
          onClick={() => {
            setDetail(node.id)
          }}
        >
          <RiExpandDiagonalLine aria-hidden size={14} />
        </button>
        {children}
      </div>
      {branches.map((branch) => (
        <button
          key={branch.id}
          aria-expanded={expanded.has(branch.id)}
          className="ujr-branch-trigger"
          data-branch-trigger={branch.id}
          data-ujr-ui=""
          type="button"
          onClick={() => {
            setBranch(branch.id, !expanded.has(branch.id))
          }}
        >
          {branch.action}
          <RiArrowDownSLine aria-hidden size={14} />
        </button>
      ))}
    </article>
  )
}

function Decision({ node }: { node: JourneyNode }) {
  return (
    <article className="ujr-node ujr-decision" data-node={node.id} style={{ left: node.x, top: node.y, width: node.width, minHeight: node.height }}>
      <svg aria-hidden preserveAspectRatio="none" viewBox="0 0 160 76">
        <polygon points="14,1 146,1 159,38 146,75 14,75 1,38" />
      </svg>
      <span>{node.title}</span>
    </article>
  )
}

function Note({ node }: { node: JourneyNode }) {
  return (
    <article className="ujr-node ujr-note" data-node={node.id} style={{ left: node.x, top: node.y, width: node.width }}>
      <strong>{node.title}</strong>
      {node.state !== null || node.subtitle !== null ? <small>{node.subtitle ?? node.state}</small> : null}
    </article>
  )
}

type LayerProps = {
  place: PlaceId
  journey: Journey
  view: View
  theme: Theme
  selection: ReadonlySet<string>
  expanded: ReadonlySet<string>
  fresh: ReadonlySet<string>
  overlay: (node: JourneyNode) => React.ReactNode
}

export const NodeLayer = memo(function NodeLayer({ place, journey, view, theme, selection, expanded, fresh, overlay }: LayerProps) {
  return view.nodes.map((node) =>
    node.kind === "screen" ? (
      <ScreenCard key={node.id} expanded={expanded} fresh={fresh.has(node.id)} journey={journey} node={node} place={place} selected={selection.has(node.id)} theme={theme}>
        {overlay(node)}
      </ScreenCard>
    ) : node.kind === "decision" ? (
      <Decision key={node.id} node={node} />
    ) : (
      <Note key={node.id} node={node} />
    ),
  )
})
