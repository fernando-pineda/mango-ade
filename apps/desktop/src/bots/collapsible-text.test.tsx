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
import { AssistantParts } from "./parts"
import { UserMessageContent } from "./user-message-content"

function repeatLines(prefix: string, count: number): string {
  return Array.from({ length: count }, (_, index) => `${prefix} line ${String(index + 1)}`).join("\n")
}

function createInteractiveDom() {
  const noop = () => {}
  const scrolled: unknown[] = []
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

    scrollIntoView() {
      scrolled.push(this)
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
    scrolled,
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

  it("renders long user and assistant text in full with no toggle, clamp or fade", () => {
    const longUserText = repeatLines("Transcript entry", 28)
    const userHtml = renderToStaticMarkup(
      <UserMessageContent message={{ id: "u-long", role: "user", parts: [{ type: "text", text: longUserText }] }} />,
    )
    expect(userHtml).toContain("Transcript entry line 28")
    expect(userHtml).not.toContain("Show more")
    expect(userHtml).not.toContain('data-slot="collapsible-text')
    expect(userHtml).not.toContain("overflow-hidden")

    for (const lines of [COLLAPSIBLE_TEXT_MAX_LINES + 1, 30, 400]) {
      const html = renderToStaticMarkup(
        <AssistantParts
          parts={[{ type: "text", text: repeatLines("Assistant analysis paragraph", lines), state: "done" }]}
          streaming={false}
        />,
      )
      expect(html).toContain(`Assistant analysis paragraph line ${String(lines)}`)
      expect(html).not.toContain("Show more")
      expect(html).not.toContain('data-slot="collapsible-text')
      expect(html).not.toContain("max-h-")
    }
  })

  it("renders a very long assistant message completely", () => {
    const paragraphs = Array.from(
      { length: 300 },
      (_, index) => `Paragraph ${String(index + 1)} explains one more detail of the deploy.`,
    )
    const text = paragraphs.join("\n\n")
    expect(text.length).toBeGreaterThan(COLLAPSIBLE_TEXT_MAX_CHARS * 10)

    const html = renderToStaticMarkup(
      <AssistantParts parts={[{ type: "text", text, state: "done" }]} streaming={false} />,
    )
    for (const paragraph of paragraphs) expect(html).toContain(paragraph)
    expect(html).not.toContain("Show more")
  })

  it("keeps the explicit expand on long tool errors inside the call's own dropdown", () => {
    const dom = createInteractiveDom()
    const root = createRoot(dom.container)
    const longErrorToolPart: DynamicToolUIPart = {
      type: "dynamic-tool",
      toolCallId: "t-err",
      toolName: "tool_call",
      input: { tool: "bash", input: JSON.stringify({ command: "pnpm test" }) },
      state: "output-error",
      errorText: repeatLines("Error stack frame", 30),
    }
    act(() => {
      root.render(<AssistantParts parts={[longErrorToolPart]} streaming={false} />)
    })
    const trigger = dom.findBySlot("tool-call-trigger")[0]
    expect(trigger?.textContent).toContain("bash")
    expect(trigger?.textContent).toContain("pnpm test")
    expect(trigger?.textContent).toContain("Failed")
    expect(dom.findToggleButtons()).toHaveLength(0)

    act(() => {
      trigger?.click()
    })
    expect(trigger?.getAttribute("aria-expanded")).toBe("true")
    expect(dom.findToggleButtons()[0]?.textContent).toContain("Show more")
    expect(dom.findBySlot("collapsible-text-fade")).toHaveLength(1)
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

  it("never adds a toggle to assistant text while it streams past the old threshold", () => {
    const dom = createInteractiveDom()
    const root = createRoot(dom.container)
    const chunk1 = repeatLines("Streaming chunk", 20)
    const chunk2 = `${chunk1}\n${repeatLines("Final streaming", 30)}`

    for (const [text, streaming] of [
      ["Initial short chunk", true],
      [chunk1, true],
      [chunk2, false],
    ] as const) {
      act(() => {
        root.render(
          <AssistantParts parts={[{ type: "text", text, state: streaming ? "streaming" : "done" }]} streaming={streaming} />,
        )
      })
      expect(dom.findToggleButtons()).toHaveLength(0)
      expect(dom.findBySlot("collapsible-text-body")).toHaveLength(0)
    }
  })

  it("gives every tool call its own dropdown with an output expand and leaves the reply text whole", () => {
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
    })

    const triggers = dom.findBySlot("tool-call-trigger")
    expect(triggers).toHaveLength(2)
    expect(dom.findBySlot("tool-call")).toHaveLength(2)
    expect(dom.findToggleButtons()).toHaveLength(0)

    act(() => {
      triggers[0]?.click()
    })
    expect(triggers[0]?.getAttribute("aria-expanded")).toBe("true")
    expect(triggers[1]?.getAttribute("aria-expanded")).toBe("false")
    const toggles = dom.findToggleButtons()
    expect(toggles).toHaveLength(1)
    expect(toggles[0]?.getAttribute("aria-expanded")).toBe("false")

    act(() => {
      toggles[0]?.click()
    })
    expect(toggles[0]?.getAttribute("aria-expanded")).toBe("true")
    expect(toggles[0]?.textContent).toContain("Show less")
  })

  it("folds every reasoning block into one toggle that opens to the full text", () => {
    const dom = createInteractiveDom()
    const root = createRoot(dom.container)
    const reasoning = repeatLines("Planning step", 60)

    act(() => {
      root.render(
        <AssistantParts
          parts={[
            { type: "reasoning", text: reasoning, state: "done" },
            { type: "reasoning", text: "Second thought block", state: "done" },
          ]}
          streaming={false}
        />,
      )
    })
    const triggers = dom.findBySlot("reasoning-trigger")
    expect(triggers).toHaveLength(1)
    expect(triggers[0]?.textContent).toBe("Reasoned")

    act(() => {
      triggers[0]?.click()
    })
    const content = dom.findBySlot("trace-collapsible-content-inner")
    expect(content).toHaveLength(1)
    expect(content[0]?.textContent).toBe(`${reasoning}Second thought block`)
    expect(dom.findToggleButtons()).toHaveLength(0)
  })

  it("keeps a 20 call, 10 reasoning turn near six lines at rest and reaches every call", () => {
    const dom = createInteractiveDom()
    const root = createRoot(dom.container)
    const parts: BotUIMessage["parts"] = Array.from({ length: 20 }, (_, index) => [
      ...(index % 2 === 0 ? [{ type: "reasoning" as const, text: `Step ${String(index)}`, state: "done" as const }] : []),
      {
        type: "dynamic-tool" as const,
        toolCallId: `c${String(index)}`,
        toolName: "tool_call",
        input: { tool: "bash", input: JSON.stringify({ command: `check ${String(index)}` }) },
        state: "output-available" as const,
        output: { type: "text", text: `ok ${String(index)}` },
      },
    ]).flat()

    act(() => {
      root.render(<AssistantParts parts={[...parts, { type: "text", text: "Done.", state: "done" }]} streaming={false} />)
    })
    const reasoning = dom.findBySlot("reasoning-trigger")
    const run = dom.findBySlot("tool-run")
    const calls = dom.findBySlot("tool-call-trigger")
    expect(reasoning).toHaveLength(1)
    expect(run).toHaveLength(1)
    expect(calls).toHaveLength(20)
    expect(run[0]?.getAttribute("data-capped")).toBe("true")
    expect(run[0]?.className).toContain("max-h-20")
    expect(run[0]?.className).toContain("overflow-y-auto")
    for (const line of [...reasoning, ...calls]) expect(line.className).toContain("h-4")

    act(() => {
      calls[16]?.click()
    })
    expect(calls[16]?.getAttribute("aria-expanded")).toBe("true")
    expect(run[0]?.getAttribute("data-capped")).toBe("false")
    expect(run[0]?.className).not.toContain("max-h-20")
    expect(dom.container.textContent).toContain("check 16")
    expect(dom.container.textContent).toContain("ok 16")
    expect(dom.findBySlot("tool-call-trigger")).toHaveLength(20)
    expect(dom.scrolled.at(-1)).toBe(calls[16])

    act(() => {
      calls[3]?.click()
    })
    expect(calls[3]?.getAttribute("aria-expanded")).toBe("true")
    expect(dom.scrolled.at(-1)).toBe(calls[3])

    act(() => {
      calls[3]?.click()
      calls[16]?.click()
    })
    expect(calls.every((call) => call.getAttribute("aria-expanded") === "false")).toBe(true)
    expect(run[0]?.getAttribute("data-capped")).toBe("true")
  })

  it("leaves a run of five calls uncapped", () => {
    const dom = createInteractiveDom()
    const root = createRoot(dom.container)
    const parts: DynamicToolUIPart[] = Array.from({ length: 5 }, (_, index) => ({
      type: "dynamic-tool",
      toolCallId: `f${String(index)}`,
      toolName: "tool_call",
      input: { tool: "bash", input: JSON.stringify({ command: `step ${String(index)}` }) },
      state: "output-available",
      output: { type: "text", text: "ok" },
    }))

    act(() => {
      root.render(<AssistantParts parts={parts} streaming={false} />)
    })
    const run = dom.findBySlot("tool-run")
    expect(run[0]?.getAttribute("data-capped")).toBe("false")
    expect(run[0]?.className).not.toContain("max-h-20")
    expect(dom.findBySlot("tool-call-trigger")).toHaveLength(5)
  })

  it("renders long user messages in full in desktop and mobile tones", () => {
    const dom = createInteractiveDom()
    const root = createRoot(dom.container)
    const longUserMessage: BotUIMessage = {
      id: "u-transcript",
      role: "user",
      parts: [{ type: "text", text: repeatLines("Pasted transcript", 24) }],
    }

    for (const tone of ["desktop", "mobile"] as const) {
      act(() => {
        root.render(<UserMessageContent message={longUserMessage} tone={tone} />)
      })
      expect(dom.findToggleButtons()).toHaveLength(0)
      expect(dom.findBySlot("collapsible-text-body")).toHaveLength(0)
    }
  })
})
