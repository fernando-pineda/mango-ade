import { insertForeign, pasteClipboard } from "./actions"
import { editableTarget } from "./canvas"
import { reportError } from "./store"

export async function importForeign(html: string, text: string): Promise<boolean> {
  const figma = await import("./figma")
  const clipboard = html === "" ? null : figma.parseFigmaClipboard(html)
  if (clipboard?.buffer != null) {
    await insertForeign(figma.figmaMessageToNodes(await figma.decodeFigmaBuffer(clipboard.buffer)))
    return true
  }
  const svg = /<svg\b[\s\S]*<\/svg>/i.exec(text)?.[0] ?? /<svg\b[\s\S]*<\/svg>/i.exec(html)?.[0]
  if (svg !== undefined) {
    await insertForeign(figma.svgToNodes(svg))
    return true
  }
  const trimmed = text.trim()
  if (trimmed.startsWith("{") && /"(document|nodes)"\s*:/.test(trimmed)) {
    await insertForeign(figma.figmaRestToNodes(JSON.parse(trimmed)))
    return true
  }
  if (clipboard !== null) throw new Error("this Figma copy has no layer data; use Copy as SVG in Figma or import by link")
  return false
}

let fallback: ReturnType<typeof setTimeout> | null = null

export function armPasteFallback() {
  if (fallback !== null) clearTimeout(fallback)
  fallback = setTimeout(() => {
    fallback = null
    pasteClipboard()
  }, 0)
}

export function onDesignPaste(event: ClipboardEvent) {
  if (fallback !== null) {
    clearTimeout(fallback)
    fallback = null
  }
  if (editableTarget(event.target) || document.querySelector("[data-slot=modal], [data-design-preview]") !== null) return
  const data = event.clipboardData
  event.preventDefault()
  const html = data?.getData("text/html") ?? ""
  const text = data?.getData("text/plain") ?? ""
  importForeign(html, text)
    .then((imported) => {
      if (!imported) pasteClipboard()
    })
    .catch(reportError)
}
