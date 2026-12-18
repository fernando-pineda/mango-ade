const BLOCKED = "script, iframe, frame, frameset, object, embed, applet, portal, link, meta, base, noscript, template, animate, set"
const URL_ATTRIBUTES = new Set(["src", "poster", "background", "srcset", "lowsrc", "dynsrc"])
const LINK_ATTRIBUTES = new Set(["href", "xlink:href", "action", "formaction", "ping", "srcdoc", "data", "cite", "codebase"])

export type SanitizedMockup = { markup: string; classes: string[] }

export function safeMediaUrl(value: string): boolean {
  const url = value.replace(/[^\x21-\uffff]/gu, "").toLowerCase()
  return url.startsWith("https://") || (url.startsWith("data:image/") && !url.startsWith("data:image/svg"))
}

function safeMediaUrls(name: string, value: string): boolean {
  return name === "srcset" ? value.split(/,\s+/).every((candidate) => safeMediaUrl(candidate.trim())) : safeMediaUrl(value)
}

function cleanAttributes(element: Element): void {
  for (const { name, value } of [...element.attributes]) {
    const lower = name.toLowerCase()
    if (lower.startsWith("on") || LINK_ATTRIBUTES.has(lower)) element.removeAttribute(name)
    else if (URL_ATTRIBUTES.has(lower) && !safeMediaUrls(lower, value)) element.removeAttribute(name)
  }
}

export function sanitizeMockup(html: string): SanitizedMockup {
  const document = new DOMParser().parseFromString(html, "text/html")
  for (const element of document.querySelectorAll(BLOCKED)) element.remove()
  const classes = new Set<string>()
  for (const element of document.querySelectorAll("*")) {
    cleanAttributes(element)
    for (const name of (element.getAttribute("class") ?? "").split(/\s+/)) {
      if (name !== "") classes.add(name)
    }
  }
  const styles = [...document.head.querySelectorAll("style")].map((style) => style.outerHTML).join("")
  return { markup: styles + document.body.innerHTML, classes: [...classes].sort() }
}
