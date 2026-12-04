import { act } from "react"
import { createRoot } from "react-dom/client"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const { openUrlMock } = vi.hoisted(() => ({
  openUrlMock: vi.fn<(url: string) => Promise<void>>(),
}))

vi.mock("@/lib/ipc", () => ({
  openUrl: openUrlMock,
}))

import { Markdown } from "./markdown"

function createLinkDom() {
  const noop = () => {}
  const listeners = new WeakMap<object, Map<string, Array<(event: unknown) => void>>>()

  class MockElement {
    nodeType = 1
    tagName: string
    attributes = new Map<string, string>()
    private styleMap = new Map<string, string>()
    style: Record<string, unknown>
    childNodes: MockNode[] = []
    parentElement: MockElement | null = null
    ownerDocument: MockDocument

    constructor(tagName: string, ownerDocument: MockDocument) {
      this.tagName = tagName.toUpperCase()
      this.ownerDocument = ownerDocument
      const styleMap = this.styleMap
      this.style = new Proxy(
        {
          setProperty: (name: string, value: string) => {
            styleMap.set(name, value)
          },
          removeProperty: (name: string) => {
            styleMap.delete(name)
          },
        },
        {
          get(target, prop) {
            if (prop in target) return target[prop as keyof typeof target]
            return styleMap.get(String(prop)) ?? ""
          },
          set(_target, prop, value) {
            styleMap.set(String(prop), String(value))
            return true
          },
        },
      )
    }

    get children(): MockElement[] {
      return this.childNodes.filter((node): node is MockElement => node instanceof MockElement)
    }

    get textContent(): string {
      return this.childNodes.map((node) => node.textContent).join("")
    }

    set textContent(value: string) {
      this.childNodes = value ? [new MockTextNode(value, this.ownerDocument)] : []
      if (this.childNodes[0]) this.childNodes[0].parentElement = this
    }

    setAttribute(name: string, value: string) {
      this.attributes.set(name, value)
    }

    getAttribute(name: string): string | null {
      return this.attributes.get(name) ?? null
    }

    removeAttribute(name: string) {
      this.attributes.delete(name)
    }

    getAttributeNames(): string[] {
      return [...this.attributes.keys()]
    }

    appendChild<T extends MockNode>(node: T): T {
      this.removeChild(node)
      node.parentElement = this
      this.childNodes.push(node)
      return node
    }

    insertBefore<T extends MockNode>(node: T, before: MockNode | null): T {
      if (!before) return this.appendChild(node)
      this.removeChild(node)
      const idx = this.childNodes.indexOf(before)
      node.parentElement = this
      if (idx < 0) this.childNodes.push(node)
      else this.childNodes.splice(idx, 0, node)
      return node
    }

    removeChild<T extends MockNode>(node: T): T {
      const idx = this.childNodes.indexOf(node)
      if (idx >= 0) {
        this.childNodes.splice(idx, 1)
        node.parentElement = null
      }
      return node
    }

    addEventListener(type: string, listener: (event: unknown) => void) {
      let byType = listeners.get(this)
      if (!byType) {
        byType = new Map()
        listeners.set(this, byType)
      }
      const list = byType.get(type) ?? []
      if (!list.includes(listener)) list.push(listener)
      byType.set(type, list)
    }

    removeEventListener(type: string, listener: (event: unknown) => void) {
      const list = listeners.get(this)?.get(type)
      if (!list) return
      const idx = list.indexOf(listener)
      if (idx >= 0) list.splice(idx, 1)
    }

    dispatchEvent(event: {
      type: string
      target?: unknown
      currentTarget?: unknown
      bubbles?: boolean
      defaultPrevented?: boolean
      preventDefault?: () => void
    }) {
      event.target ??= this
      const notify = (node: MockElement | null) => {
        if (!node) return
        event.currentTarget = node
        const list = listeners.get(node)?.get(event.type) ?? []
        for (const listener of [...list]) listener(event)
        if (event.bubbles) notify(node.parentElement)
      }
      notify(this)
      return !event.defaultPrevented
    }

    focus = noop
    blur = noop

    click() {
      const event = {
        type: "click",
        bubbles: true,
        defaultPrevented: false,
        preventDefault() {
          this.defaultPrevented = true
        },
      }
      this.dispatchEvent(event)
      return event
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
  class MockHTMLIFrameElement extends MockHTMLElement {}

  class MockDocument {
    nodeType = 9
    activeElement: MockElement | null = null
    documentElement: MockElement
    body: MockElement

    constructor() {
      this.documentElement = new MockHTMLElement("html", this)
      this.body = new MockHTMLElement("body", this)
      this.documentElement.appendChild(this.body)
    }

    createElement(tagName: string) {
      return new MockHTMLElement(tagName, this)
    }

    createElementNS(_ns: string, tagName: string) {
      return new MockSVGElement(tagName, this)
    }

    createTextNode(text: string) {
      return new MockTextNode(text, this)
    }

    createComment(text: string) {
      return new MockCommentNode(text, this)
    }

    addEventListener = noop
    removeEventListener = noop
    dispatchEvent = () => true
    getSelection = () => null
  }

  const doc = new MockDocument()
  const container = doc.createElement("div")
  doc.body.appendChild(container)
  const win = {
    document: doc,
    HTMLElement: MockHTMLElement,
    SVGElement: MockSVGElement,
    HTMLIFrameElement: MockHTMLIFrameElement,
    Element: MockElement,
    Text: MockTextNode,
    Node: MockElement,
    addEventListener: noop,
    removeEventListener: noop,
    getComputedStyle: () => ({ getPropertyValue: () => "" }),
  }

  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  vi.stubGlobal("window", win)
  vi.stubGlobal("document", doc)
  vi.stubGlobal("HTMLElement", MockHTMLElement)
  vi.stubGlobal("SVGElement", MockSVGElement)
  vi.stubGlobal("HTMLIFrameElement", MockHTMLIFrameElement)
  vi.stubGlobal("Element", MockElement)
  vi.stubGlobal("Node", MockElement)
  vi.stubGlobal("getComputedStyle", win.getComputedStyle)

  const walk = (node: MockElement, visit: (el: MockElement) => void) => {
    visit(node)
    for (const child of node.children) walk(child, visit)
  }

  const findAnchors = (): MockElement[] => {
    const found: MockElement[] = []
    walk(container, (el) => {
      if (el.tagName === "A") found.push(el)
    })
    return found
  }

  const findButtons = (): MockElement[] => {
    const found: MockElement[] = []
    walk(container, (el) => {
      if (el.tagName === "BUTTON") found.push(el)
    })
    return found
  }

  return { container, findAnchors, findButtons }
}

describe("Markdown", () => {
  beforeEach(() => {
    openUrlMock.mockReset()
    openUrlMock.mockResolvedValue(undefined)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it("renders external links as anchors without link-safety modal buttons", () => {
    const html = renderToStaticMarkup(
      <Markdown>{"Visit [Mango](https://mango.app/docs?tab=mobile) or http://localhost:3000"}</Markdown>,
    )

    expect(html).toContain('<a ')
    expect(html).toContain('href="https://mango.app/docs?tab=mobile"')
    expect(html).toContain('href="http://localhost:3000"')
    expect(html).not.toContain("<button")
    expect(html).not.toContain("Open external link")
  })

  it("opens https and http links directly via openUrl and calls preventDefault", () => {
    const dom = createLinkDom()
    const root = createRoot(dom.container as unknown as HTMLElement)

    act(() => {
      root.render(
        <Markdown>{"[HTTPS link](https://example.com/oauth?code=1) and [HTTP link](http://example.com/status)"}</Markdown>,
      )
    })

    expect(dom.findButtons()).toHaveLength(0)
    const anchors = dom.findAnchors()
    expect(anchors).toHaveLength(2)

    let firstEvent: { defaultPrevented: boolean } | undefined
    let secondEvent: { defaultPrevented: boolean } | undefined
    act(() => {
      firstEvent = anchors[0]?.click()
      secondEvent = anchors[1]?.click()
    })

    expect(firstEvent?.defaultPrevented).toBe(true)
    expect(secondEvent?.defaultPrevented).toBe(true)
    expect(openUrlMock).toHaveBeenCalledTimes(2)
    expect(openUrlMock).toHaveBeenNthCalledWith(1, "https://example.com/oauth?code=1")
    expect(openUrlMock).toHaveBeenNthCalledWith(2, "http://example.com/status")
  })

  it("does not invoke openUrl for anchor links and keeps an unfinished link label as text", () => {
    const dom = createLinkDom()
    const root = createRoot(dom.container as unknown as HTMLElement)

    act(() => {
      root.render(<Markdown>{"[Section](#details) and [Loading](https://example.com/incomplete"}</Markdown>)
    })

    const anchors = dom.findAnchors()
    expect(anchors.map((anchor) => anchor.textContent)).toEqual(["Section", "https://example.com/incomplete"])
    expect(dom.container.textContent).toContain("[Loading](")

    let anchorEvent: { defaultPrevented: boolean } | undefined
    act(() => {
      anchorEvent = anchors[0]?.click()
    })

    expect(anchorEvent?.defaultPrevented).toBe(false)
    expect(openUrlMock).not.toHaveBeenCalled()
  })
})
