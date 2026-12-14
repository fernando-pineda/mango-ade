import { RiDeleteBinLine } from "@remixicon/react"
import { lazy, Suspense, useMemo, useState } from "react"

import { cx } from "@/utils/cx"

import { deleteSelection, setBreakpoint } from "./actions"
import { Choice, NumberField, Section, TextField } from "./fields"
import { ShaderSection } from "./shader-section"
import { AppearanceSection, EffectsSection, FillSection, GridItemSection, LayoutModeSection, StrokeSection, TypographySection } from "./style-sections"
import { VectorSection } from "./vector-section"
import { KIND_ICONS } from "./layers-panel"
import { exportStore } from "./signals"
import { commit, designStore } from "./store"
import { tokenStyle } from "./tokens"
import { inAutoLayout } from "./tree"
import { BREAKPOINTS, breakpointLabel, type DesignNode, type NodePatch } from "./types"

const MotionInspector = lazy(() => import("./motion-inspector"))
const AgentPanel = lazy(() => import("./agent-panel"))

const INSPECTOR_TABS = ["style", "agent", "motion"] as const
type InspectorTab = (typeof INSPECTOR_TABS)[number]

function NodeInspector({ page, node, flex, gridChild }: { page: number; node: DesignNode; flex: boolean; gridChild: boolean }) {
  const set = (patch: NodePatch, key: string | null = null) => commit(page, [{ op: "update", id: node.id, set: patch }], key)
  const Icon = KIND_ICONS[node.kind]
  const code = node.code
  return (
    <>
      <div className="flex items-center gap-2 border-b border-separator-border px-3 py-2.5">
        <Icon aria-hidden className="shrink-0 text-foreground-icon-secondary" size={16} />
        <span className="truncate text-body-2-medium text-text-primary" data-inspector-name="">
          {node.name}
        </span>
        <span className="ms-auto shrink-0 rounded-md bg-background-tertiary-default px-1.5 py-px text-caption-2-medium text-text-secondary capitalize">{node.kind}</span>
      </div>
      <Section title="Layout">
        {node.frame !== null ? (
          <Choice
            label="Breakpoint"
            options={BREAKPOINTS.map((breakpoint) => ({ value: breakpoint, label: breakpointLabel(breakpoint) }))}
            value={node.frame.breakpoint}
            onChange={(breakpoint) => {
              setBreakpoint(page, node, breakpoint)
            }}
          />
        ) : null}
        <div className="grid grid-cols-2 gap-2">
          <NumberField
            disabled={flex}
            label="X"
            value={node.x}
            onCommit={(x) => {
              set({ x })
            }}
          />
          <NumberField
            disabled={flex}
            label="Y"
            value={node.y}
            onCommit={(y) => {
              set({ y })
            }}
          />
          <NumberField
            label="W"
            min={0}
            value={node.width}
            onCommit={(width) => {
              set(node.frame !== null && node.frame.breakpoint !== "custom" ? { width, frame: { breakpoint: "custom" } } : { width })
            }}
          />
          <NumberField
            label="H"
            min={0}
            value={node.height}
            onCommit={(height) => {
              set(node.frame !== null && node.frame.breakpoint !== "custom" ? { height, frame: { breakpoint: "custom" } } : { height })
            }}
          />
        </div>
      </Section>
      {node.kind === "frame" || node.kind === "group" ? <LayoutModeSection node={node} set={set} /> : null}
      {gridChild ? <GridItemSection node={node} set={set} /> : null}
      <FillSection node={node} set={set} />
      {node.kind !== "text" ? <StrokeSection node={node} set={set} /> : null}
      <AppearanceSection node={node} set={set} />
      <EffectsSection node={node} set={set} />
      <TypographySection node={node} set={set} />
      {node.kind === "vector" ? <VectorSection node={node} page={page} set={set} /> : null}
      <ShaderSection node={node} page={page} set={set} />
      {code !== null ? (
        <Section title="Code">
          <Choice
            label="Language"
            options={[
              { value: "html", label: "HTML (Tailwind + UI libraries)" },
              { value: "jsx", label: "JSX (shown as code)" },
            ]}
            value={code.language}
            onChange={(language) => {
              set({ code: { language } })
            }}
          />
          <TextField
            label="Source"
            mono
            multiline
            value={code.source}
            onCommit={(source) => {
              set({ code: { source } })
            }}
          />
        </Section>
      ) : null}
      <Section title="Export">
        <div className="grid grid-cols-4 gap-1" data-inspector-export="">
          {(["png", "svg", "tsx", "figma"] as const).map((format) => (
            <button
              key={format}
              className="h-8 cursor-pointer rounded-lg bg-background-tertiary-default text-caption-1-medium text-text-secondary uppercase hover:text-text-primary"
              data-inspector-export-format={format}
              type="button"
              onClick={() => {
                exportStore.set(format)
              }}
            >
              {format === "figma" ? "Figma" : format}
            </button>
          ))}
        </div>
      </Section>
    </>
  )
}

export function Inspector() {
  const page = designStore.use((state) => state.activePage)
  const selection = designStore.use((state) => state.selection)
  const entry = designStore.use((state) => (state.activePage === null ? undefined : state.cache.get(state.activePage)))
  const [tab, setTab] = useState<InspectorTab>("style")
  const tokenSet = designStore.use((state) => state.project?.settings.tokens)
  const tokens = useMemo(() => (tokenSet === undefined ? undefined : tokenStyle(tokenSet)), [tokenSet])
  const node = selection.length === 1 && entry !== undefined ? entry.index.byId.get(selection[0] ?? "") : undefined
  const parent = node?.parent == null || entry === undefined ? undefined : entry.index.byId.get(node.parent)
  return (
    <aside className={cx("flex shrink-0 flex-col overflow-hidden border-l border-separator-border bg-background-secondary-default", tab === "agent" ? "w-[360px]" : "w-[280px]")} data-design-inspector="" style={tokens}>
      <div className="flex h-10 shrink-0 items-center gap-1 border-b border-separator-border px-2" role="tablist" aria-label="Inspector">
        {INSPECTOR_TABS.map((item, at) => (
          <button
            key={item}
            aria-controls={`inspector-${item}`}
            aria-selected={tab === item}
            className={cx("cursor-pointer rounded-lg px-2.5 py-1 text-body-2-medium capitalize outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring", tab === item ? "bg-background-tertiary-default text-text-primary" : "text-text-secondary hover:text-text-primary")}
            data-inspector-tab={item}
            id={`inspector-tab-${item}`}
            role="tab"
            tabIndex={tab === item ? 0 : -1}
            type="button"
            onClick={() => {
              setTab(item)
            }}
            onKeyDown={(event) => {
              if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
                event.preventDefault()
                const other = INSPECTOR_TABS[(at + (event.key === "ArrowRight" ? 1 : INSPECTOR_TABS.length - 1)) % INSPECTOR_TABS.length] ?? "style"
                setTab(other)
                document.getElementById(`inspector-tab-${other}`)?.focus()
              }
            }}
          >
            {item}
          </button>
        ))}
      </div>
      <div aria-labelledby={`inspector-tab-${tab}`} className={cx("min-h-0 flex-1", tab === "agent" ? "flex flex-col" : "overflow-y-auto")} id={`inspector-${tab}`} role="tabpanel">
        {tab === "agent" ? (
          <Suspense fallback={null}>
            <AgentPanel />
          </Suspense>
        ) : page !== null && entry !== undefined && node !== undefined ? (
          tab === "style" ? (
            <NodeInspector key={node.id} flex={inAutoLayout(entry.index, node)} gridChild={parent?.layout?.mode === "grid"} node={node} page={page} />
          ) : (
            <Suspense fallback={null}>
              <MotionInspector key={node.id} node={node} page={page} />
            </Suspense>
          )
        ) : selection.length > 1 ? (
          <div className="flex flex-col gap-3 px-3 py-3">
            <p className="text-body-2-medium text-text-primary">{selection.length} layers selected</p>
            <button className="flex h-8 items-center gap-1.5 rounded-lg px-2 text-body-2-medium text-text-destructive hover:bg-background-tertiary-default" type="button" onClick={deleteSelection}>
              <RiDeleteBinLine aria-hidden size={14} />
              Delete layers
            </button>
          </div>
        ) : tab === "motion" && page !== null ? (
          <Suspense fallback={null}>
            <MotionInspector node={null} page={page} />
          </Suspense>
        ) : (
          <p className="px-3 py-3 text-caption-1-regular text-text-tertiary">Select a layer to edit its layout, fill, stroke, effects, text, shader or code.</p>
        )}
      </div>
    </aside>
  )
}
