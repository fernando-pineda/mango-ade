import { useEffect, useState } from "react"

import { Button } from "@/components/base/buttons/button"
import { Modal, ModalBody, ModalFooter, ModalHeader } from "@/components/base/modal/modal"
import { writeClipboardText } from "@/lib/ipc"
import { cx } from "@/utils/cx"

import { insertForeign } from "./actions"
import { componentSource } from "./codegen-tsx"
import { buildScene, exportRoots } from "./export-scene"
import { downloadBlob, downloadText, slug } from "./files"
import { fetchFigmaFile } from "./ipc"
import { importForeign } from "./paste"
import type { ExportFormat } from "./signals"
import { designStore } from "./store"

const FORMATS: readonly { id: ExportFormat; label: string }[] = [
  { id: "png", label: "PNG" },
  { id: "svg", label: "SVG" },
  { id: "tsx", label: "TSX" },
  { id: "figma", label: "Figma" },
]

type Result = { kind: "png"; blob: Blob; url: string; width: number; height: number } | { kind: "text"; text: string; mime: string; extension: string; preview: string | null }

const FIELD = "w-full rounded-xl border border-border-button-default bg-background-primary-default px-3 py-2 text-body-regular text-text-primary outline-none placeholder:text-text-placeholder focus:border-border-focus-ring"

function Segmented<T extends string | number>({ label, value, options, onChange }: { label: string; value: T; options: readonly { id: T; label: string }[]; onChange: (value: T) => void }) {
  return (
    <div aria-label={label} className="flex gap-0.5 rounded-xl bg-background-tertiary-default p-0.5" role="radiogroup">
      {options.map((option) => (
        <button
          key={String(option.id)}
          aria-checked={value === option.id}
          className={cx("rounded-lg px-2.5 py-1 text-body-2-medium", value === option.id ? "bg-background-primary-default text-text-primary shadow-[0_1px_2px_rgb(0_0_0/0.08)]" : "text-text-secondary hover:text-text-primary")}
          data-export-option={String(option.id)}
          role="radio"
          type="button"
          onClick={() => {
            onChange(option.id)
          }}
        >
          {option.label}
        </button>
      ))}
    </div>
  )
}

async function render(format: ExportFormat, scope: "selection" | "page", scale: number): Promise<Result> {
  const { activePage, cache, selection, project, place, library, assets } = designStore.get()
  const entry = activePage === null ? undefined : cache.get(activePage)
  if (activePage === null || entry === undefined || project === null) throw new Error("open a page to export")
  const ids = scope === "selection" ? selection : []
  const roots = exportRoots(entry.index, ids)
  const name = roots.length === 1 && roots[0] !== undefined ? roots[0].name : (designStore.get().pages.find((page) => page.id === activePage)?.name ?? project.name)
  if (format === "tsx") {
    const context = { library, assetName: (id: number) => assets.find((asset) => asset.id === id)?.name ?? `asset-${String(id)}` }
    const placed = new Map(roots.map((node) => [node.id, node]))
    const text = componentSource(name, entry.nodes.map((node) => placed.get(node.id) ?? node), roots.map((node) => node.id), context, null)
    return { kind: "text", text, mime: "text/plain", extension: "tsx", preview: null }
  }
  const scene = await buildScene({ nodes: entry.nodes, index: entry.index, roots, tokens: project.settings.tokens, theme: project.settings.theme, place, project: project.id, page: activePage, liveCanvas: document.querySelector("[data-design-canvas]") })
  if (format === "png") {
    const { scenePng } = await import("./export-png")
    const blob = await scenePng(scene, scale)
    return { kind: "png", blob, url: URL.createObjectURL(blob), width: Math.ceil(scene.width * scale), height: Math.ceil(scene.height * scale) }
  }
  const { sceneSvg } = await import("./export-svg")
  const text = sceneSvg(scene)
  return { kind: "text", text, mime: "image/svg+xml", extension: "svg", preview: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(text)}` }
}

export default function ExportDialog({ initial, onClose }: { initial: ExportFormat; onClose: () => void }) {
  const hasSelection = designStore.use((state) => state.selection.length > 0)
  const [format, setFormat] = useState<ExportFormat>(initial)
  const [scope, setScope] = useState<"selection" | "page">(hasSelection ? "selection" : "page")
  const [scale, setScale] = useState(2)
  const key = `${format}|${scope}|${String(scale)}`
  const [rendered, setRendered] = useState<{ key: string; result: Result | null; error: string | null }>({ key: "", result: null, error: null })
  const [copied, setCopied] = useState<string | null>(null)
  const [copyError, setCopyError] = useState<{ key: string; message: string } | null>(null)
  useEffect(() => {
    let alive = true
    render(format, scope, scale)
      .then((next) => {
        if (alive) setRendered({ key: `${format}|${scope}|${String(scale)}`, result: next, error: null })
        else if (next.kind === "png") URL.revokeObjectURL(next.url)
      })
      .catch((failure: unknown) => {
        if (alive) setRendered({ key: `${format}|${scope}|${String(scale)}`, result: null, error: failure instanceof Error ? failure.message : String(failure) })
      })
    return () => {
      alive = false
    }
  }, [format, scope, scale])
  const result = rendered.key === key ? rendered.result : null
  const error = copyError?.key === key ? copyError.message : rendered.key === key ? rendered.error : null
  useEffect(
    () => () => {
      if (result?.kind === "png") URL.revokeObjectURL(result.url)
    },
    [result],
  )
  const name = slug(designStore.get().pages.find((page) => page.id === designStore.get().activePage)?.name ?? "design")
  const copy = async () => {
    if (result === null) return
    try {
      if (result.kind === "png") await navigator.clipboard.write([new ClipboardItem({ "image/png": result.blob })])
      else await writeClipboardText(result.text)
      setCopied(key)
    } catch (failure) {
      setCopyError({ key, message: `Could not copy: ${failure instanceof Error ? failure.message : String(failure)}` })
    }
  }
  const save = () => {
    if (result === null) return
    if (result.kind === "png") downloadBlob(`${name}@${String(scale)}x.png`, result.blob)
    else downloadText(`${name}.${result.extension}`, result.text, result.mime)
  }
  return (
    <Modal
      isOpen
      size="lg"
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <ModalHeader title="Export" />
      <ModalBody>
        <div className="flex flex-col gap-3" data-export-dialog="">
          <div className="flex flex-wrap items-center gap-2">
            <Segmented label="Format" options={FORMATS} value={format} onChange={setFormat} />
            <Segmented
              label="Scope"
              options={[
                { id: "selection", label: "Selection" },
                { id: "page", label: "Page" },
              ]}
              value={hasSelection ? scope : "page"}
              onChange={setScope}
            />
            {format === "png" ? (
              <Segmented
                label="Scale"
                options={[
                  { id: 1, label: "1x" },
                  { id: 2, label: "2x" },
                ]}
                value={scale}
                onChange={setScale}
              />
            ) : null}
          </div>
          {format === "figma" ? <p className="text-caption-1-regular text-text-tertiary">Copy for Figma puts layered SVG on the clipboard; paste it into Figma with Ctrl or Cmd V to get frames, vectors, text, fills and radii as layers.</p> : null}
          <div className="flex h-[420px] items-center justify-center overflow-auto rounded-2xl bg-[repeating-conic-gradient(var(--color-background-tertiary-default)_0_25%,transparent_0_50%)] bg-[length:20px_20px] p-3" data-export-preview="">
            {error !== null ? (
              <p className="max-w-md text-center text-body-2-regular text-text-destructive" data-export-error="">
                {error}
              </p>
            ) : result === null ? (
              <p className="text-body-2-regular text-text-tertiary">Rendering…</p>
            ) : result.kind === "png" ? (
              <img alt="PNG export preview" className="max-h-full max-w-full object-contain shadow-[0_8px_24px_-8px_rgb(0_0_0/0.25)]" data-export-png={`${String(result.width)}x${String(result.height)}`} src={result.url} />
            ) : result.preview !== null ? (
              <img alt="SVG export preview" className="max-h-full max-w-full object-contain" data-export-svg="" src={result.preview} />
            ) : (
              <pre className="size-full overflow-auto rounded-xl bg-[#0f1115] p-3 text-left font-mono text-[12px] leading-[1.5] text-[#d6dae4]" data-export-code="">
                {result.text}
              </pre>
            )}
          </div>
          {result?.kind === "png" ? <p className="text-caption-1-regular text-text-tertiary">{result.width} × {result.height} px</p> : null}
        </div>
      </ModalBody>
      <ModalFooter>
        <Button size="small" variant="secondary" onClick={onClose}>
          Close
        </Button>
        <Button data-export-copy="" disabled={result === null} size="small" variant="secondary" onClick={() => void copy()}>
          {copied === key ? "Copied" : format === "figma" ? "Copy for Figma" : "Copy"}
        </Button>
        <Button data-export-download="" disabled={result === null} size="small" onClick={save}>
          Download
        </Button>
      </ModalFooter>
    </Modal>
  )
}

export function FigmaImportDialog({ onClose }: { onClose: () => void }) {
  const [link, setLink] = useState("")
  const [token, setToken] = useState("")
  const [text, setText] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const done = (work: Promise<boolean>) => {
    setBusy(true)
    setError(null)
    work
      .then((imported) => {
        if (imported) onClose()
        else setError("Nothing to import: paste Figma layers, SVG markup or Figma JSON")
      })
      .catch((failure: unknown) => {
        setError(failure instanceof Error ? failure.message : String(failure))
      })
      .finally(() => {
        setBusy(false)
      })
  }
  const fromLink = async () => {
    const figma = await import("./figma")
    const parsed = figma.figmaLink(link)
    if (parsed === null) throw new Error("paste a figma.com/design or figma.com/file link")
    await insertForeign(figma.figmaRestToNodes(await fetchFigmaFile(parsed.file, parsed.nodes, token)))
    return true
  }
  return (
    <Modal
      isOpen
      size="md"
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <ModalHeader title="Import from Figma" />
      <ModalBody>
        <div className="flex flex-col gap-3" data-figma-import="">
          <label className="flex flex-col gap-1.5">
            <span className="text-body-2-medium text-text-secondary">Paste layers copied in Figma, Copy as SVG, or Figma JSON</span>
            <textarea
              className={cx(FIELD, "min-h-28 resize-y font-mono text-caption-1-regular")}
              data-figma-paste=""
              placeholder="Press Ctrl or Cmd V here"
              value={text}
              onChange={(event) => {
                setText(event.target.value)
              }}
              onPaste={(event) => {
                const html = event.clipboardData.getData("text/html")
                if (!html.includes("(figma") && !html.includes("<svg")) return
                event.preventDefault()
                done(importForeign(html, event.clipboardData.getData("text/plain")))
              }}
            />
          </label>
          <Button data-figma-paste-import="" disabled={busy || text.trim() === ""} size="small" variant="secondary" onClick={() => {
            done(importForeign("", text))
          }}>
            Import pasted content
          </Button>
          <div className="flex flex-col gap-2 border-t border-separator-border pt-3">
            <span className="text-body-2-medium text-text-secondary">Or import a frame by link</span>
            <input
              className={FIELD}
              data-figma-link=""
              placeholder="https://www.figma.com/design/…?node-id=1-2"
              value={link}
              onChange={(event) => {
                setLink(event.target.value)
              }}
            />
            <input
              autoComplete="off"
              className={FIELD}
              data-figma-token=""
              placeholder="Personal access token (used once, never saved)"
              type="password"
              value={token}
              onChange={(event) => {
                setToken(event.target.value)
              }}
            />
            <Button data-figma-link-import="" disabled={busy || link.trim() === "" || token.trim() === ""} size="small" variant="secondary" onClick={() => {
              done(fromLink())
            }}>
              Import from link
            </Button>
          </div>
          {error !== null ? <p className="text-caption-1-regular text-text-destructive" data-figma-error="">{error}</p> : null}
        </div>
      </ModalBody>
      <ModalFooter>
        <Button size="small" variant="secondary" onClick={onClose}>
          Close
        </Button>
      </ModalFooter>
    </Modal>
  )
}
