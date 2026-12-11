import { useState } from "react"

import { cx } from "@/utils/cx"

import { Choice, LABEL, Section, TextField } from "./fields"
import type { Setter } from "./style-sections"
import type { DesignNode, PointType } from "./types"
import { deleteSelectedPoint, enterVectorEdit, exitVectorEdit, toggleClosed, updateSelectedPoint, vectorStore } from "./vector-editor"
import { mapPaths, normalizePaths, setPointType, svgToPaths } from "./vector-math"

const TYPES: readonly { value: PointType; label: string }[] = [
  { value: "corner", label: "Corner" },
  { value: "smooth", label: "Smooth" },
  { value: "symmetric", label: "Symmetric" },
]

export function VectorSection({ node, page, set }: { node: DesignNode; page: number; set: Setter }) {
  const vector = node.vector
  const edit = vectorStore.use((state) => (state.edit?.node === node.id ? state.edit : null))
  const [markup, setMarkup] = useState("")
  const [problem, setProblem] = useState<string | null>(null)
  if (vector == null) return null
  const selected = edit?.selected == null ? null : (edit.paths[edit.selected.path]?.points[edit.selected.point] ?? null)
  const importSvg = () => {
    try {
      const normalized = normalizePaths(svgToPaths(markup))
      if (normalized === null) throw new Error("the SVG has no drawable paths")
      const scale = Math.min(node.width / normalized.bounds.width, node.height / normalized.bounds.height)
      const paths = mapPaths(normalized.paths, (point) => ({ x: Math.round(point.x * scale * 1000) / 1000, y: Math.round(point.y * scale * 1000) / 1000 }))
      const width = Math.max(1, normalized.bounds.width * scale)
      const height = Math.max(1, normalized.bounds.height * scale)
      exitVectorEdit()
      set({ width: Math.round(width * 100) / 100, height: Math.round(height * 100) / 100, vector: { viewBox: { width, height }, paths } })
      setProblem(null)
      setMarkup("")
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error))
    }
  }
  return (
    <Section title="Vector">
      <button
        aria-pressed={edit !== null}
        className={cx("flex h-8 cursor-pointer items-center justify-center rounded-lg text-body-2-medium", edit === null ? "bg-background-tertiary-default text-text-primary hover:bg-background-tertiary-hover" : "bg-accent-500 text-white")}
        data-edit-path=""
        type="button"
        onClick={() => {
          if (edit === null) enterVectorEdit(page, node)
          else exitVectorEdit()
        }}
      >
        {edit === null ? "Edit path" : "Done editing"}
      </button>
      {edit !== null ? (
        <div className="flex flex-col gap-2">
          <p className="text-caption-2-regular text-text-tertiary">Drag anchors and handles, Alt-drag to break symmetry, click a segment to add an anchor, Delete removes the selected one.</p>
          {selected !== null ? (
            <>
              <div className="grid grid-cols-3 gap-1" role="radiogroup" aria-label="Point type">
                {TYPES.map((type) => (
                  <button key={type.value} aria-checked={selected.pointType === type.value} className={cx("h-7 cursor-pointer rounded-md text-caption-1-medium", selected.pointType === type.value ? "bg-accent-500 text-white" : "bg-background-tertiary-default text-text-secondary")} role="radio" type="button" onClick={() => {
                    updateSelectedPoint((point, prev, next) => setPointType(point, type.value, prev, next))
                  }}>
                    {type.label}
                  </button>
                ))}
              </div>
              <button className="h-7 cursor-pointer rounded-md text-body-2-medium text-text-destructive hover:bg-background-tertiary-default" type="button" onClick={deleteSelectedPoint}>
                Delete anchor
              </button>
            </>
          ) : null}
          {edit.paths.map((path, index) => (
            <label key={path.id} className="flex items-center justify-between text-body-2-regular text-text-secondary">
              <span>
                Path {index + 1} · {path.points.length} anchors
              </span>
              <span className="flex items-center gap-1.5">
                Closed
                <input aria-label={"Path " + String(index + 1) + " closed"} checked={path.closed} type="checkbox" onChange={() => {
                  toggleClosed(index)
                }} />
              </span>
            </label>
          ))}
        </div>
      ) : null}
      <div className="grid grid-cols-2 gap-2">
        <Choice label="Fill rule" options={[{ value: "nonzero", label: "Non-zero" }, { value: "evenodd", label: "Even-odd" }]} value={vector.fillRule} onChange={(fillRule) => {
          set({ vector: { fillRule } })
        }} />
        <Choice label="Line cap" options={[{ value: "butt", label: "Butt" }, { value: "round", label: "Round" }, { value: "square", label: "Square" }]} value={vector.strokeLinecap} onChange={(strokeLinecap) => {
          set({ vector: { strokeLinecap } })
        }} />
        <Choice label="Line join" options={[{ value: "miter", label: "Miter" }, { value: "round", label: "Round" }, { value: "bevel", label: "Bevel" }]} value={vector.strokeLinejoin} onChange={(strokeLinejoin) => {
          set({ vector: { strokeLinejoin } })
        }} />
        <TextField label="Dash array" value={vector.strokeDasharray ?? ""} onCommit={(dashes) => {
          set({ vector: { strokeDasharray: dashes.trim() === "" ? null : dashes.trim() } })
        }} />
      </div>
      <div className="flex flex-col gap-1">
        <span className={LABEL}>Import SVG</span>
        <textarea
          aria-label="SVG markup"
          className="min-h-16 w-full resize-y rounded-md bg-background-tertiary-default px-2 py-1.5 font-mono text-[11px] text-text-primary outline-none focus:ring-2 focus:ring-border-focus-ring"
          placeholder={'<svg>…</svg> or path data like M0 0 L10 10'}
          spellCheck={false}
          value={markup}
          onChange={(event) => {
            setMarkup(event.target.value)
          }}
          onKeyDown={(event) => {
            event.stopPropagation()
          }}
        />
        {problem !== null ? <span className="text-caption-2-medium text-text-destructive" role="alert">{problem}</span> : null}
        <button className="h-7 cursor-pointer rounded-md bg-background-tertiary-default text-body-2-medium text-text-primary disabled:opacity-50" data-import-svg="" disabled={markup.trim() === ""} type="button" onClick={importSvg}>
          Import SVG into this vector
        </button>
      </div>
    </Section>
  )
}
