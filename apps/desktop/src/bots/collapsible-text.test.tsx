import { act } from "react"
import { createRoot } from "react-dom/client"
import { renderToStaticMarkup } from "react-dom/server"
import type { DynamicToolUIPart } from "ai"
import { afterEach, describe, expect, it, vi } from "vitest"

import type { BotUIMessage } from "./chunks"
import {
  COLLAPSIBLE_TEXT_MAX_CHARS,
  COLLAPSIBLE_TEXT_MAX_LINES,
  CollapsibleText,
  shouldCollapseText,
} from "./collapsible-text"
import { AssistantParts, ToolGroupRow } from "./parts"
import { UserMessageContent } from "./user-message-content"

function repeatLines(prefix: string, count: number): string {
  return Array.from({ length: count }, (_, index) => `${prefix} line ${String(index + 1)}`).join("\n")
}

function createInteractiveDom() {
  const noop = () => {}
  const listeners = new WeakMap<object, Map<string, Array<(event: unknown) => void>>>()

  class MockElement {
    nodeType = 1
    tagName: string
    attributes = new Map<string, string>()
    private styleMap = new Map<string, string>()
    style = {
      setProperty: (name: string, value: string) => {
        this.styleMap.set(name, value)
      },
      removeProperty: (name: string) => {
        this.styleMap.delete(name)
      },
      getPropertyValue: (name: string) => this.styleMap.get(name) ?? "",
    }
    childNodes: MockNode[] = []
    parentElement: MockElement | null = null
    ownerDocument!: MockDocument
    private _textContent = ""

    constructor(tagName: string, ownerDocument: MockDocument) {
      this.tagName = tagName.toUpperCase()
      this.ownerDocument = ownerDocument
    }

    get children(): MockElement[] {
      return this.childNodes.filter((node): node is MockElement => node instanceof MockElement)
    }

    get firstChild(): MockNode | null {
      return this.childNodes[0] ?? null
    }

    get nextSibling(): MockNode | null {
      if (!this.parentElement) return null
      const siblings = this.parentElement.childNodes
      const idx = siblings.indexOf(this)
      return idx >= 0 && idx + 1 < siblings.length ? (siblings[idx + 1] ?? null) : null
    }

    get textContent(): string {
      if (this.childNodes.length === 0) return this._textContent
      return this.childNodes.map((child) => child.textContent).join("")
    }

    set textContent(value: string) {
      this._textContent = value
      this.childNodes = []
    }

    get className(): string {
      return this.attributes.get("class") ?? ""
    }

    set className(value: string) {
      this.attributes.set("class", value)
    }

    setAttribute(name: string, value: unknown) {
      this.attributes.set(name, String(value))
    }

    getAttribute(name: string): string | null {
      return this.attributes.get(name) ?? null
    }

    hasAttribute(name: string): boolean {
      return this.attributes.has(name)
    }

    removeAttribute(name: string) {
      this.attributes.delete(name)
    }

    appendChild<T extends MockNode>(node: T): T {
      node.parentElement = this
      this.childNodes.push(node)
      return node
    }

    removeChild<T extends MockNode>(node: T): T {
      const idx = this.childNodes.indexOf(node)
      if (idx >= 0) this.childNodes.splice(idx, 1)
      node.parentElement = null
      return node
    }

    insertBefore<T extends MockNode>(node: T, ref: MockNode | null): T {
      node.parentElement = this
      if (ref === null) {
        this.childNodes.push(node)
        return node
      }
      const idx = this.childNodes.indexOf(ref)
      if (idx >= 0) this.childNodes.splice(idx, 0, node)
      else this.childNodes.push(node)
      return node
    }

    addEventListener(type: string, listener: (event: unknown) => void) {
      let map = listeners.get(this)
      if (!map) {
        map = new Map()
        listeners.set(this, map)
      }
      const list = map.get(type) ?? []
      list.push(listener)
      map.set(type, list)
    }

    removeEventListener(type: string, listener: (event: unknown) => void) {
      const list = listeners.get(this)?.get(type)
      if (!list) return
      const idx = list.indexOf(listener)
      if (idx >= 0) list.splice(idx, 1)
    }

    dispatchEvent(event: { type: string; target?: unknown; currentTarget?: unknown; bubbles?: boolean; preventDefault?: () => void }) {
      event.target ??= this
      const notify = (node: MockElement | null) => {
        if (!node) return
        event.currentTarget = node
        const list = listeners.get(node)?.get(event.type) ?? []
        for (const listener of [...list]) listener(event)
        if (event.bubbles) notify(node.parentElement)
      }
      notify(this)
      return true
    }

    focus = noop
    blur = noop
    click() {
      this.dispatchEvent({ type: "click", bubbles: true, preventDefault: noop })
    }
  }

  class MockTextNode {
    nodeType = 3
    parentElement: MockElement | null = null
    ownerDocument: MockDocument
    nodeValue: string

    constructor(text: string, ownerDocument: MockDocument) {
      this.nodeValue = text
      this.ownerDocument = ownerDocument
    }

    get textContent(): string {
      return this.nodeValue
    }

    set textContent(value: string) {
      this.nodeValue = value
    }
  }

  class MockCommentNode {
    nodeType = 8
    parentElement: MockElement | null = null
    ownerDocument: MockDocument
    nodeValue: string
    textContent = ""

    constructor(text: string, ownerDocument: MockDocument) {
      this.nodeValue = text
      this.ownerDocument = ownerDocument
    }
  }

  type MockNode = MockElement | MockTextNode | MockCommentNode

  class MockHTMLElement extends MockElement {}
  class MockSVGElement extends MockElement {}

  class MockDocument {
    nodeType = 9
    activeElement: MockElement | null = null
    body: MockElement
    documentElement: MockElement
    addEventListener = noop
    removeEventListener = noop
    dispatchEvent = () => true
    getSelection = () => null

    constructor() {
      this.documentElement = new MockHTMLElement("html", this)
      this.body = new MockHTMLElement("body", this)
      this.documentElement.appendChild(this.body)
    }

    createElement(tag: string): MockElement {
      return new MockHTMLElement(tag, this)
    }

    createElementNS(_ns: string, tag: string): MockElement {
      return new MockSVGElement(tag, this)
    }

    createTextNode(text: string): MockTextNode {
      return new MockTextNode(text, this)
    }

    createComment(text: string): MockCommentNode {
      return new MockCommentNode(text, this)
    }
  }

  const doc = new MockDocument()
  const container = doc.createElement("div")
  doc.body.appendChild(container)

  class MockHTMLIFrameElement extends MockHTMLElement {}
  const win = {
    document: doc,
    HTMLElement: MockHTMLElement,
    SVGElement: MockSVGElement,
    HTMLIFrameElement: MockHTMLIFrameElement,
    Element: MockElement,
    Node: MockElement,
    addEventListener: noop,
    removeEventListener: noop,
    getComputedStyle: () => ({ getPropertyValue: () => "" }),
    matchMedia: () => ({
      matches: false,
      media: "",
      onchange: null,
      addListener: noop,
      removeListener: noop,
      addEventListener: noop,
      removeEventListener: noop,
      dispatchEvent: () => false,
    }),
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    requestAnimationFrame: (cb: FrameRequestCallback) =>
      globalThis.setTimeout(() => {
        cb(Date.now())
      }, 0),
    cancelAnimationFrame: (id: number) => {
      globalThis.clearTimeout(id)
    },
  }

  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  vi.stubGlobal("window", win)
  vi.stubGlobal("document", doc)
  vi.stubGlobal("Element", MockElement)
  vi.stubGlobal("HTMLElement", MockHTMLElement)
  vi.stubGlobal("SVGElement", MockSVGElement)
  vi.stubGlobal("HTMLIFrameElement", MockHTMLIFrameElement)
  vi.stubGlobal("Node", MockElement)
  vi.stubGlobal("getComputedStyle", win.getComputedStyle)

  const findAll = (predicate: (el: MockElement) => boolean, root: MockElement = container): MockElement[] => {
    const out: MockElement[] = []
    const visit = (node: MockElement) => {
      if (predicate(node)) out.push(node)
      for (const child of node.children) visit(child)
    }
    visit(root)
    return out
  }

  return {
    container: container as unknown as HTMLElement,
    findToggleButtons: () =>
      findAll((el) => el.tagName === "BUTTON" && el.getAttribute("data-slot") === "collapsible-text-toggle"),
    findBySlot: (slot: string) => findAll((el) => el.getAttribute("data-slot") === slot),
  }
}

describe("shouldCollapseText", () => {
  it("never collapses short or normal text within line and character thresholds", () => {
    expect(shouldCollapseText("")).toBe(false)
    expect(shouldCollapseText("Short message")).toBe(false)
    expect(shouldCollapseText(repeatLines("Normal", COLLAPSIBLE_TEXT_MAX_LINES))).toBe(false)
    expect(shouldCollapseText("a".repeat(COLLAPSIBLE_TEXT_MAX_CHARS))).toBe(false)
  })

  it("collapses text exceeding line or character thresholds", () => {
    expect(shouldCollapseText(repeatLines("Long", COLLAPSIBLE_TEXT_MAX_LINES + 1))).toBe(true)
    expect(shouldCollapseText("a".repeat(COLLAPSIBLE_TEXT_MAX_CHARS + 1))).toBe(true)
  })
})

describe("CollapsibleText and chat integrations", () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it("renders short text uncollapsed with no Show more button", () => {
    const userMessage: BotUIMessage = {
      id: "u-short",
      role: "user",
      parts: [{ type: "text", text: "Please summarize the build status." }],
    }
    const userHtml = renderToStaticMarkup(<UserMessageContent message={userMessage} />)
    expect(userHtml).not.toContain("Show more")
    expect(userHtml).not.toContain('data-slot="collapsible-text-fade"')

    const assistantHtml = renderToStaticMarkup(
      <AssistantParts
        parts={[{ type: "text", text: "All checks passed cleanly.", state: "done" }]}
        streaming={false}
      />,
    )
    expect(assistantHtml).not.toContain("Show more")
    expect(assistantHtml).not.toContain('data-slot="collapsible-text-fade"')
  })

  it("renders long assistant text, user transcripts, and tool outputs collapsed by default with gradient and accessible toggle", () => {
    const longUser: BotUIMessage = {
      id: "u-long",
      role: "user",
      parts: [{ type: "text", text: repeatLines("Transcript entry", 28) }],
    }
    const userHtml = renderToStaticMarkup(<UserMessageContent message={longUser} />)
    expect(userHtml).toContain("Show more")
    expect(userHtml).toContain('aria-expanded="false"')
    expect(userHtml).toContain('data-slot="collapsible-text-fade"')
    expect(userHtml).toContain("bg-gradient-to-t")
    expect(userHtml).toContain("pointer-events-none")
    expect(userHtml).toContain("select-text")
    expect(userHtml).toContain("select-none")

    const longAssistantHtml = renderToStaticMarkup(
      <AssistantParts
        parts={[{ type: "text", text: repeatLines("Assistant analysis paragraph", 30), state: "done" }]}
        streaming={false}
      />,
    )
    expect(longAssistantHtml).toContain("Show more")
    expect(longAssistantHtml).toContain('aria-expanded="false"')
    expect(longAssistantHtml).toContain('data-slot="collapsible-text-fade"')
    expect(longAssistantHtml).toContain("select-text")
    expect(longAssistantHtml).toContain("select-none")

    const longErrorToolPart: DynamicToolUIPart = {
      type: "dynamic-tool",
      toolCallId: "t-err",
      toolName: "tool_call",
      input: { tool: "bash", input: JSON.stringify({ command: "pnpm test" }) },
      state: "output-error",
      errorText: repeatLines("Error stack frame", 30),
    }
    const toolGroupWithErrorHtml = renderToStaticMarkup(
      <ToolGroupRow defaultOpen parts={[longErrorToolPart]} streaming={false} />,
    )
    expect(toolGroupWithErrorHtml).toContain("bash")
    expect(toolGroupWithErrorHtml).toContain("pnpm test")
  })

  it("toggles between Show more and Show less interactively and updates aria-expanded", () => {
    const dom = createInteractiveDom()
    const root = createRoot(dom.container)
    const longText = repeatLines("Detailed log line", 26)

    act(() => {
      root.render(
        <CollapsibleText text={longText}>
          <span className="block whitespace-pre-wrap">{longText}</span>
        </CollapsibleText>,
      )
    })

    const buttons = dom.findToggleButtons()
    expect(buttons).toHaveLength(1)
    const button = buttons[0]
    if (!button) throw new Error("Expected toggle button")

    expect(button.textContent).toContain("Show more")
    expect(button.getAttribute("type")).toBe("button")
    expect(button.getAttribute("aria-expanded")).toBe("false")
    expect(button.className).toContain("select-none")
    expect(dom.findBySlot("collapsible-text-fade")).toHaveLength(1)
    expect(dom.findBySlot("collapsible-text-body")[0]?.className).toContain("select-text")
    expect(dom.findBySlot("collapsible-text-body")[0]?.className).toContain("overflow-hidden")

    act(() => {
      button.click()
    })

    expect(button.textContent).toContain("Show less")
    expect(button.getAttribute("aria-expanded")).toBe("true")
    expect(dom.findBySlot("collapsible-text-fade")).toHaveLength(0)
    expect(dom.findBySlot("collapsible-text-body")[0]?.className).not.toContain("overflow-hidden")

    act(() => {
      button.click()
    })

    expect(button.textContent).toContain("Show more")
    expect(button.getAttribute("aria-expanded")).toBe("false")
    expect(dom.findBySlot("collapsible-text-fade")).toHaveLength(1)
  })

  it("keeps streaming updates collapsed by default and preserves user-expanded state across new chunks", () => {
    const dom = createInteractiveDom()
    const root = createRoot(dom.container)

    act(() => {
      root.render(
        <AssistantParts parts={[{ type: "text", text: "Initial short chunk", state: "streaming" }]} streaming />,
      )
    })
    expect(dom.findToggleButtons()).toHaveLength(0)

    const chunk1 = repeatLines("Streaming chunk", 20)
    act(() => {
      root.render(
        <AssistantParts parts={[{ type: "text", text: chunk1, state: "streaming" }]} streaming />,
      )
    })

    let button = dom.findToggleButtons()[0]
    if (!button) throw new Error("Expected toggle button once streaming exceeds threshold")
    expect(button.getAttribute("aria-expanded")).toBe("false")

    const chunk2 = `${chunk1}\n${repeatLines("More streaming", 5)}`
    act(() => {
      root.render(
        <AssistantParts parts={[{ type: "text", text: chunk2, state: "streaming" }]} streaming />,
      )
    })
    button = dom.findToggleButtons()[0]
    expect(button?.getAttribute("aria-expanded")).toBe("false")

    act(() => {
      button?.click()
    })
    expect(button?.getAttribute("aria-expanded")).toBe("true")
    expect(button?.textContent).toContain("Show less")

    const chunk3 = `${chunk2}\n${repeatLines("Final streaming", 5)}`
    act(() => {
      root.render(
        <AssistantParts parts={[{ type: "text", text: chunk3, state: "done" }]} streaming={false} />,
      )
    })

    button = dom.findToggleButtons()[0]
    expect(button?.getAttribute("aria-expanded")).toBe("true")
    expect(button?.textContent).toContain("Show less")
    expect(dom.findBySlot("collapsible-text-fade")).toHaveLength(0)
  })

  it("collapses large tool outputs inside expanded tool rows and coexists with repeated tool groups and show_artifact", () => {
    const dom = createInteractiveDom()
    const root = createRoot(dom.container)
    const longOutput = repeatLines("PASS test suite", 30)
    const bashPart = (id: string, command: string, outputText: string): DynamicToolUIPart => ({
      type: "dynamic-tool",
      toolCallId: id,
      toolName: "tool_call",
      input: { tool: "bash", input: JSON.stringify({ command }) },
      state: "output-available",
      output: { type: "text", text: outputText },
    })

    act(() => {
      root.render(
        <AssistantParts
          parts={[
            bashPart("1", "pnpm test", longOutput),
            {
              type: "dynamic-tool",
              toolCallId: "2",
              toolName: "show_artifact",
              input: { title: "Artifact Preview", kind: "markdown", language: null, content: "Artifact body" },
              state: "output-available",
              output: { type: "text", text: "ok" },
            },
            { type: "text", text: repeatLines("Summary line", 24), state: "done" },
          ]}
          streaming={false}
        />,
      )
    })

    const traceTriggers = dom.findBySlot("trace-collapsible-trigger")
    expect(traceTriggers).toHaveLength(1)
    expect(dom.findToggleButtons()).toHaveLength(1)

    act(() => {
      traceTriggers[0]?.click()
    })

    const togglesAfterToolOpen = dom.findToggleButtons()
    expect(togglesAfterToolOpen).toHaveLength(2)
    expect(togglesAfterToolOpen[0]?.getAttribute("aria-expanded")).toBe("false")
    expect(togglesAfterToolOpen[1]?.getAttribute("aria-expanded")).toBe("false")

    act(() => {
      togglesAfterToolOpen[0]?.click()
    })
    expect(togglesAfterToolOpen[0]?.getAttribute("aria-expanded")).toBe("true")
    expect(togglesAfterToolOpen[0]?.textContent).toContain("Show less")

    const groupedHtml = renderToStaticMarkup(
      <AssistantParts
        parts={[
          bashPart("1", "echo 1", repeatLines("ok", 25)),
          bashPart("2", "echo 2", "short"),
          {
            type: "dynamic-tool",
            toolCallId: "3",
            toolName: "show_artifact",
            input: { title: "Artifact Preview", kind: "markdown", language: null, content: "Artifact body" },
            state: "output-available",
            output: { type: "text", text: "ok" },
          },
          { type: "text", text: repeatLines("Summary line", 24), state: "done" },
        ]}
        streaming={false}
      />,
    )

    expect(groupedHtml).toContain(">×2</span>")
    expect(groupedHtml).toContain("Artifact Preview")
    expect(groupedHtml).toContain("Artifact body")
    expect(groupedHtml).toContain("Show more")
  })

  it("toggles long user messages in desktop and mobile tones and wires aria-controls to body id", () => {
    const dom = createInteractiveDom()
    const root = createRoot(dom.container)
    const longUserMessage: BotUIMessage = {
      id: "u-transcript",
      role: "user",
      parts: [{ type: "text", text: repeatLines("Pasted transcript", 24) }],
    }

    act(() => {
      root.render(<UserMessageContent message={longUserMessage} tone="mobile" />)
    })

    const button = dom.findToggleButtons()[0]
    const body = dom.findBySlot("collapsible-text-body")[0]
    expect(button).toBeDefined()
    expect(body).toBeDefined()
    expect(button?.getAttribute("aria-controls")).toBe(body?.getAttribute("id"))
    expect(button?.getAttribute("aria-expanded")).toBe("false")

    act(() => {
      button?.click()
    })
    expect(button?.getAttribute("aria-expanded")).toBe("true")
    expect(button?.textContent).toContain("Show less")
  })
})