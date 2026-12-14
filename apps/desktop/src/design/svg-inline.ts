const SVG_NS = "http://www.w3.org/2000/svg"

const ELEMENTS = new Set([
  "svg", "g", "path", "rect", "circle", "ellipse", "line", "polyline", "polygon", "text", "tspan", "textPath", "defs", "symbol", "use", "title", "desc",
  "linearGradient", "radialGradient", "stop", "clipPath", "mask", "pattern", "marker", "image", "animate", "animateTransform", "animateMotion", "mpath",
  "filter", "feBlend", "feColorMatrix", "feComponentTransfer", "feComposite", "feDropShadow", "feFlood", "feFuncA", "feFuncB", "feFuncG", "feFuncR",
  "feGaussianBlur", "feMerge", "feMergeNode", "feMorphology", "feOffset", "feTurbulence", "feDisplacementMap",
])

const PREFIXED = new Set(["xml:space", "xml:lang", "xlink:href"])
const BLOCKED_ATTRIBUTES = new Set(["class", "tabindex", "autofocus", "pointer-events", "xmlns", "nonce", "part", "slot", "is", "contenteditable", "popover"])
const BLOCKED_STYLES = new Set(["position", "pointer-events", "z-index", "inset", "top", "left", "right", "bottom", "behavior", "-moz-binding"])
const UNSAFE_MARKUP = /<(script|style|foreignObject|iframe|object|embed|link|meta|template|noscript|html|body|head)\b/i
const ATTRIBUTE = /^[a-zA-Z][-a-zA-Z0-9_.:]*$/
const RASTER = /^data:image\/(png|jpe?g|gif|webp);base64,[a-z0-9+/=\s]*$/i
const URL_REF = /url\(\s*(['"]?)([^'")]*)\1\s*\)/gi
const UNSAFE_VALUE = /\\|image-set|image\(|src\(|@import|expression\(|javascript:|vbscript:/i

function escapeText(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
}

function escapeAttribute(value: string): string {
  return escapeText(value).replaceAll('"', "&quot;")
}

export function isInlineSvg(source: string): boolean {
  const trimmed = source.trim()
  return /^<svg[\s>]/i.test(trimmed) && /<\/svg>$/i.test(trimmed) && !UNSAFE_MARKUP.test(trimmed)
}

function rewriteUrls(value: string, ids: ReadonlyMap<string, string>): string | null {
  if (UNSAFE_VALUE.test(value)) return null
  let safe = (value.match(/url\(/gi) ?? []).length === (value.match(URL_REF) ?? []).length
  const rewritten = value.replace(URL_REF, (_match, _quote: string, target: string) => {
    const id = target.startsWith("#") ? ids.get(target.slice(1)) : undefined
    if (id === undefined) safe = false
    return `url(#${id ?? ""})`
  })
  return safe ? rewritten : null
}

function cleanStyle(value: string, ids: ReadonlyMap<string, string>): string | null {
  if (value.includes("/*")) return null
  const kept = value
    .split(";")
    .map((declaration) => declaration.trim())
    .filter((declaration) => declaration !== "" && !BLOCKED_STYLES.has(declaration.split(":")[0]?.trim().toLowerCase() ?? ""))
    .join(";")
  return kept === "" ? null : rewriteUrls(kept, ids)
}

function rewriteTiming(value: string, ids: ReadonlyMap<string, string>): string {
  return value
    .split(";")
    .map((part) => {
      const trimmed = part.trim()
      const dot = trimmed.indexOf(".")
      const id = dot > 0 ? ids.get(trimmed.slice(0, dot)) : undefined
      return id === undefined ? trimmed : id + trimmed.slice(dot)
    })
    .join(";")
}

function attributeValue(element: Element, name: string, value: string, ids: ReadonlyMap<string, string>): string | null {
  if (name === "href" || name === "xlink:href") {
    const trimmed = value.trim()
    const id = trimmed.startsWith("#") ? ids.get(trimmed.slice(1)) : undefined
    if (id !== undefined) return `#${id}`
    return element.localName === "image" && RASTER.test(trimmed) ? trimmed : null
  }
  if (name === "id") return ids.get(value) ?? null
  if (name === "style") return cleanStyle(value, ids)
  if (name === "begin" || name === "end") return rewriteTiming(value, ids)
  return rewriteUrls(value, ids)
}

function attributes(element: Element, ids: ReadonlyMap<string, string>): string | null {
  let out = ""
  const animated = element.localName.startsWith("animate")
  for (const attribute of element.attributes) {
    const lower = attribute.name.toLowerCase()
    if (!ATTRIBUTE.test(attribute.name) || lower.startsWith("on") || lower.startsWith("data-") || (lower.includes(":") && !PREFIXED.has(lower)) || BLOCKED_ATTRIBUTES.has(lower)) continue
    if (animated && lower === "attributename" && /href|^on/i.test(attribute.value.trim())) return null
    const value = attributeValue(element, lower === "xlink:href" ? "href" : lower, attribute.value, ids)
    if (value === null) continue
    out += ` ${lower === "xlink:href" ? "href" : attribute.name}="${escapeAttribute(value)}"`
  }
  return out
}

function serialize(node: Node, ids: ReadonlyMap<string, string>): string {
  if (node.nodeType === 3) return escapeText(node.nodeValue ?? "")
  if (node.nodeType !== 1) return ""
  const element = node as Element
  if (element.namespaceURI !== SVG_NS || !ELEMENTS.has(element.localName)) return ""
  const attrs = attributes(element, ids)
  if (attrs === null) return ""
  let children = ""
  for (const child of element.childNodes) children += serialize(child, ids)
  return `<${element.localName}${attrs}>${children}</${element.localName}>`
}

export function svgDataUrl(markup: string, width: number, height: number): string {
  return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(`<svg xmlns="${SVG_NS}" width="${String(width)}" height="${String(height)}" viewBox="0 0 ${String(width)} ${String(height)}">${markup}</svg>`)
}

export function sanitizeSvg(source: string, prefix: string): string | null {
  if (!isInlineSvg(source)) return null
  const body = new DOMParser().parseFromString(source.trim(), "text/html").body
  const root = body.firstElementChild
  if (root === null || body.childElementCount !== 1 || root.namespaceURI !== SVG_NS || root.localName !== "svg") return null
  const ids = new Map<string, string>()
  for (const element of root.querySelectorAll("[id]")) {
    const id = element.getAttribute("id") ?? ""
    if (id !== "") ids.set(id, `${prefix}-${id}`)
  }
  return serialize(root, ids)
}
