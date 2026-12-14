import { useEffect, useMemo, useRef, useState } from "react"

import { camera, focusNode } from "./canvas"
import { designStore, setDetail, setTheme, toggleMinimap, togglePalette } from "./store"
import type { Theme } from "./types"

type Entry = { label: string; meta: string; run: (detail: boolean) => void }

export function fuzzy(query: string, text: string): number {
  if (query === "") return 1
  const q = query.toLowerCase()
  const t = text.toLowerCase()
  const at = t.indexOf(q)
  if (at !== -1) return 100 - at
  let qi = 0
  let score = 0
  for (let ti = 0; ti < t.length && qi < q.length; ti += 1) {
    if (t[ti] === q[qi]) {
      qi += 1
      score += 2
    }
  }
  return qi === q.length ? score : 0
}

export function Palette({ theme }: { theme: Theme }) {
  const journey = designStore.use((state) => state.journey)
  const [query, setQuery] = useState("")
  const [index, setIndex] = useState(0)
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => {
    input.current?.focus()
  }, [])
  const entries = useMemo((): Entry[] => {
    if (journey === null) return []
    const node = (id: string) => (detail: boolean) => {
      if (detail) setDetail(id)
      else focusNode(journey, id)
    }
    return [
      ...journey.graph.nodes.map((item) => ({ label: item.title, meta: item.kind === "screen" ? "Screen" : item.kind === "decision" ? "Decision" : "Step", run: node(item.id) })),
      ...journey.branches.flatMap((branch) => branch.nodes.map((item) => ({ label: item.title, meta: branch.title, run: node(item.id) }))),
      { label: "Fit to screen", meta: "0", run: () => {
        camera.fit()
      } },
      { label: `Switch to ${theme === "light" ? "dark" : "light"} screenshots`, meta: "Theme", run: () => {
        setTheme(theme === "light" ? "dark" : "light")
      } },
      { label: "Toggle minimap", meta: "M", run: toggleMinimap },
    ]
  }, [journey, theme])
  const matches = entries
    .map((entry) => ({ entry, score: Math.max(fuzzy(query.trim(), entry.label), fuzzy(query.trim(), entry.meta) * 0.6) }))
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 12)
    .map((item) => item.entry)
  const selected = Math.min(index, Math.max(0, matches.length - 1))
  const run = (entry: Entry | undefined, detail: boolean) => {
    togglePalette(false)
    entry?.run(detail)
  }
  return (
    <div
      aria-label="Quick jump"
      aria-modal="true"
      className="ujr-palette"
      data-palette=""
      data-ujr-ui=""
      role="dialog"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) togglePalette(false)
      }}
    >
      <div className="ujr-palette-card">
        <input
          ref={input}
          aria-label="Search frames and actions"
          placeholder="Jump to a screen, branch or action…"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value)
            setIndex(0)
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape") togglePalette(false)
            else if (event.key === "ArrowDown") setIndex(Math.min(matches.length - 1, selected + 1))
            else if (event.key === "ArrowUp") setIndex(Math.max(0, selected - 1))
            else if (event.key === "Enter") run(matches[selected], event.shiftKey)
            else return
            event.preventDefault()
          }}
        />
        <ul role="listbox">
          {matches.length === 0 ? <li className="ujr-empty">No matching frames or actions</li> : null}
          {matches.map((entry, at) => (
            <li key={`${entry.meta}-${entry.label}-${String(at)}`}>
              <button
                aria-selected={at === selected}
                role="option"
                type="button"
                onClick={(event) => {
                  run(entry, event.shiftKey)
                }}
                onMouseEnter={() => {
                  setIndex(at)
                }}
              >
                <span>{entry.label}</span>
                <small>{entry.meta}</small>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  )
}
