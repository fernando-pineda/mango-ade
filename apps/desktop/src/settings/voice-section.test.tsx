import { act } from "react"
import { createRoot } from "react-dom/client"
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest"

const harness = vi.hoisted(() => {
  type Listener = (event: Record<string, unknown>) => void

  class FakeNode {
    nodeType: number
    ownerDocument: FakeDocument
    parentNode: FakeNode | null = null
    parentElement: FakeElement | null = null
    childNodes: FakeNode[] = []
    listeners = new Map<string, Set<{ fn: Listener; capture: boolean; once: boolean }>>()

    constructor(nodeType: number, ownerDocument: FakeDocument) {
      this.nodeType = nodeType
      this.ownerDocument = ownerDocument
    }

    get nodeName(): string {
      if (this.nodeType === 9) return "#document"
      if (this.nodeType === 8) return "#comment"
      if (this.nodeType === 3) return "#text"
      return ""
    }

    get nextSibling(): FakeNode | null {
      if (!this.parentNode) return null
      const idx = this.parentNode.childNodes.indexOf(this)
      return idx >= 0 ? (this.parentNode.childNodes[idx + 1] ?? null) : null
    }

    get previousSibling(): FakeNode | null {
      if (!this.parentNode) return null
      const idx = this.parentNode.childNodes.indexOf(this)
      return idx > 0 ? (this.parentNode.childNodes[idx - 1] ?? null) : null
    }

    get firstChild(): FakeNode | null {
      return this.childNodes[0] ?? null
    }

    get lastChild(): FakeNode | null {
      return this.childNodes.at(-1) ?? null
    }

    appendChild<T extends FakeNode>(child: T): T {
      return this.insertBefore(child, null)
    }

    insertBefore<T extends FakeNode>(child: T, ref: FakeNode | null): T {
      if (child.parentNode) child.parentNode.removeChild(child)
      child.parentNode = this
      child.parentElement = this instanceof FakeElement ? this : null
      if (ref === null) {
        this.childNodes.push(child)
      } else {
        const idx = this.childNodes.indexOf(ref)
        if (idx === -1) this.childNodes.push(child)
        else this.childNodes.splice(idx, 0, child)
      }
      return child
    }

    removeChild<T extends FakeNode>(child: T): T {
      const idx = this.childNodes.indexOf(child)
      if (idx !== -1) this.childNodes.splice(idx, 1)
      child.parentNode = null
      child.parentElement = null
      return child
    }

    contains(node: unknown): boolean {
      if (node === this) return true
      return this.childNodes.some((child) => child.contains(node))
    }

    getRootNode(): FakeDocument {
      return this.ownerDocument
    }

    get textContent(): string {
      return this.childNodes.map((child) => child.textContent).join("")
    }

    set textContent(value: string) {
      for (const child of [...this.childNodes]) this.removeChild(child)
      if (value !== "") this.appendChild(new FakeText(value, this.ownerDocument))
    }

    addEventListener(type: string, fn: Listener, options?: boolean | AddEventListenerOptions) {
      const capture = typeof options === "boolean" ? options : Boolean(options?.capture)
      const once = typeof options === "object" ? Boolean(options.once) : false
      let set = this.listeners.get(type)
      if (!set) {
        set = new Set()
        this.listeners.set(type, set)
      }
      set.add({ fn, capture, once })
    }

    removeEventListener(type: string, fn: Listener, options?: boolean | EventListenerOptions) {
      const capture = typeof options === "boolean" ? options : Boolean(options?.capture)
      const set = this.listeners.get(type)
      if (!set) return
      for (const entry of set) {
        if (entry.fn === fn && entry.capture === capture) {
          set.delete(entry)
          break
        }
      }
    }

    dispatchEvent(event: Record<string, unknown>): boolean {
      const path: FakeNode[] = [this]
      let cursor: FakeNode | null = this.parentNode
      while (cursor) {
        path.push(cursor)
        cursor = cursor.parentNode
      }
      event.target = this
      event.defaultPrevented = false
      event.preventDefault = () => {
        event.defaultPrevented = true
      }
      event.stopPropagation = () => {
        event._stopped = true
      }
      for (let i = path.length - 1; i >= 0; i -= 1) {
        const node = path[i]
        if (!node) continue
        event.currentTarget = node
        const set = node.listeners.get(String(event.type))
        if (set) {
          for (const entry of [...set]) {
            if (entry.capture) {
              if (entry.once) set.delete(entry)
              entry.fn(event)
            }
          }
        }
        if (event._stopped) return !event.defaultPrevented
      }
      for (const node of path) {
        event.currentTarget = node
        const set = node.listeners.get(String(event.type))
        if (set) {
          for (const entry of [...set]) {
            if (!entry.capture) {
              if (entry.once) set.delete(entry)
              entry.fn(event)
            }
          }
        }
        if (event._stopped || event.bubbles === false) break
      }
      return !event.defaultPrevented
    }
  }

  class FakeText extends FakeNode {
    data: string
    constructor(data: string, ownerDocument: FakeDocument) {
      super(3, ownerDocument)
      this.data = data
    }
    override get textContent(): string {
      return this.data
    }
    override set textContent(value: string) {
      this.data = value
    }
    get nodeValue(): string {
      return this.data
    }
    set nodeValue(value: string) {
      this.data = value
    }
  }

  class FakeComment extends FakeNode {
    data: string
    constructor(data: string, ownerDocument: FakeDocument) {
      super(8, ownerDocument)
      this.data = data
    }
    override get textContent(): string {
      return ""
    }
  }

  class FakeElement extends FakeNode {
    tagName: string
    namespaceURI: string
    attributes = new Map<string, string>()
    style: Record<string, string> & { setProperty: (k: string, v: string) => void; removeProperty: (k: string) => void }
    value = ""
    disabled = false

    constructor(tagName: string, ownerDocument: FakeDocument, namespaceURI = "http://www.w3.org/1999/xhtml") {
      super(1, ownerDocument)
      this.tagName = namespaceURI === "http://www.w3.org/1999/xhtml" ? tagName.toUpperCase() : tagName
      this.namespaceURI = namespaceURI
      const styleObj: Record<string, unknown> = {
        setProperty(k: string, v: string) {
          styleObj[k] = v
        },
        removeProperty(k: string) {
          styleObj[k] = ""
        },
      }
      this.style = styleObj as FakeElement["style"]
    }

    override get nodeName(): string {
      return this.tagName
    }

    get localName(): string {
      return this.tagName.toLowerCase()
    }

    get className(): string {
      return this.attributes.get("class") ?? ""
    }

    set className(val: string) {
      this.attributes.set("class", val)
    }

    get classList() {
      const read = () => (this.attributes.get("class") ?? "").split(/\s+/).filter(Boolean)
      return {
        add: (...names: string[]) => {
          const set = new Set(read())
          for (const name of names) set.add(name)
          this.attributes.set("class", [...set].join(" "))
        },
        remove: (...names: string[]) => {
          const set = new Set(read())
          for (const name of names) set.delete(name)
          this.attributes.set("class", [...set].join(" "))
        },
        contains: (name: string) => read().includes(name),
      }
    }

    setAttribute(name: string, value: string) {
      this.attributes.set(name, value)
      if (name === "value") this.value = value
      if (name === "disabled") this.disabled = true
    }

    getAttribute(name: string): string | null {
      return this.attributes.get(name) ?? null
    }

    hasAttribute(name: string): boolean {
      return this.attributes.has(name)
    }

    removeAttribute(name: string) {
      this.attributes.delete(name)
      if (name === "disabled") this.disabled = false
    }

    getBoundingClientRect() {
      return { top: 0, left: 0, bottom: 32, right: 120, width: 120, height: 32, x: 0, y: 0 }
    }

    getClientRects() {
      return [this.getBoundingClientRect()]
    }

    focus() {
      this.ownerDocument.activeElement = this
    }

    blur() {
      if (this.ownerDocument.activeElement === this) this.ownerDocument.activeElement = this.ownerDocument.body
    }

    matches() {
      return false
    }

    click() {
      if (this.disabled) return
      this.dispatchEvent({ type: "click", bubbles: true, button: 0 })
    }

    querySelector(selector: string): FakeElement | null {
      return this.querySelectorAll(selector)[0] ?? null
    }

    querySelectorAll(selector: string): FakeElement[] {
      const matches: FakeElement[] = []
      const attrMatch = /^\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]$/.exec(selector.trim())
      const visit = (node: FakeNode) => {
        for (const child of node.childNodes) {
          if (child instanceof FakeElement) {
            if (attrMatch) {
              const attrName = attrMatch[1]
              const expected = attrMatch[2]
              if (attrName !== undefined) {
                const actual = child.getAttribute(attrName)
                if (expected === undefined ? actual !== null : actual === expected) matches.push(child)
              }
            }
            visit(child)
          }
        }
      }
      visit(this)
      return matches
    }
  }

  class FakeDocument extends FakeNode {
    body: FakeElement
    head: FakeElement
    documentElement: FakeElement
    activeElement: FakeElement | null = null
    defaultView: Record<string, unknown> = {}
    visibilityState = "visible"

    constructor() {
      super(9, null as unknown as FakeDocument)
      this.ownerDocument = this
      this.documentElement = new FakeElement("html", this)
      this.head = new FakeElement("head", this)
      this.body = new FakeElement("body", this)
      this.documentElement.appendChild(this.head)
      this.documentElement.appendChild(this.body)
      this.appendChild(this.documentElement)
    }

    createElement(tag: string) {
      return new FakeElement(tag, this)
    }

    createElementNS(ns: string, tag: string) {
      return new FakeElement(tag, this, ns)
    }

    createTextNode(data: string) {
      return new FakeText(data, this)
    }

    createComment(data: string) {
      return new FakeComment(data, this)
    }

    querySelector(selector: string): FakeElement | null {
      return this.documentElement.querySelector(selector)
    }

    querySelectorAll(selector: string): FakeElement[] {
      return this.documentElement.querySelectorAll(selector)
    }
  }

  const doc = new FakeDocument()
  const container = doc.createElement("div")
  doc.body.appendChild(container)

  const FakeIFrameElement = function HTMLIFrameElement() {}
  const win: Record<string, unknown> = {
    location: { search: "" },
    document: doc,
    Node: FakeNode,
    Element: FakeElement,
    HTMLElement: FakeElement,
    SVGElement: FakeElement,
    HTMLInputElement: FakeElement,
    HTMLButtonElement: FakeElement,
    HTMLIFrameElement: FakeIFrameElement,
    Document: FakeDocument,
    Event: class FakeEvent {
      type: string
      bubbles: boolean
      constructor(type: string, init?: { bubbles?: boolean }) {
        this.type = type
        this.bubbles = init?.bubbles ?? false
      }
    },
    MouseEvent: class FakeMouseEvent {
      type: string
      bubbles: boolean
      constructor(type: string, init?: { bubbles?: boolean }) {
        this.type = type
        this.bubbles = init?.bubbles ?? true
      }
    },
    addEventListener: () => {},
    removeEventListener: () => {},
    getComputedStyle: () => ({ getPropertyValue: () => "", display: "block" }),
    matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
    requestAnimationFrame: (cb: FrameRequestCallback) => setTimeout(() => {
      cb(performance.now())
    }, 0),
    cancelAnimationFrame: () => {},
    ResizeObserver: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
    IntersectionObserver: class {
      observe() {}
      unobserve() {}
      disconnect() {}
      takeRecords() {
        return []
      }
    },
    navigator: { userAgent: "Mozilla/5.0", maxTouchPoints: 0 },
  }
  doc.defaultView = win

  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  vi.stubGlobal("window", win)
  vi.stubGlobal("document", doc)
  vi.stubGlobal("Node", FakeNode)
  vi.stubGlobal("Element", FakeElement)
  vi.stubGlobal("HTMLElement", FakeElement)
  vi.stubGlobal("SVGElement", FakeElement)
  vi.stubGlobal("HTMLInputElement", FakeElement)
  vi.stubGlobal("HTMLButtonElement", FakeElement)
  vi.stubGlobal("HTMLIFrameElement", FakeIFrameElement)
  vi.stubGlobal("ResizeObserver", win.ResizeObserver)
  vi.stubGlobal("IntersectionObserver", win.IntersectionObserver)
  vi.stubGlobal("getComputedStyle", win.getComputedStyle)
  vi.stubGlobal("requestAnimationFrame", win.requestAnimationFrame)
  vi.stubGlobal("cancelAnimationFrame", win.cancelAnimationFrame)
  vi.stubGlobal("navigator", win.navigator)
  vi.stubGlobal("CSS", { supports: () => false, escape: (value: string) => value })

  return { doc, container }
})

type PlayAudioOptions = { onStart?: () => void; onEnd?: () => void; onError?: (err: string) => void }
const playAudioClipMock = vi.fn<(clip: unknown, options?: PlayAudioOptions) => () => void>()
const unlockCallAudioMock = vi.fn<() => void>()

vi.mock("@/bots/calls-audio", () => ({
  playAudioClip: (clip: unknown, options?: PlayAudioOptions) => playAudioClipMock(clip, options),
  unlockCallAudio: () => {
    unlockCallAudioMock()
  },
}))

const getVoiceSettingsMock = vi.fn<(...args: unknown[]) => Promise<VoiceSettings>>()
const saveVoiceSettingsMock = vi.fn<(...args: unknown[]) => Promise<VoiceSettings>>()
const listVoicesMock = vi.fn<(...args: unknown[]) => Promise<unknown[]>>()
const testVoiceMock = vi.fn<(...args: unknown[]) => Promise<{ mimeType: string; base64: string }>>()

vi.mock("@/bots/calls-ipc", () => ({
  getVoiceSettings: (...args: unknown[]) => getVoiceSettingsMock(...args),
  saveVoiceSettings: (...args: unknown[]) => saveVoiceSettingsMock(...args),
  listVoices: (...args: unknown[]) => listVoicesMock(...args),
  testVoice: (...args: unknown[]) => testVoiceMock(...args),
}))

vi.mock("@/bots/ipc", () => ({
  botHistory: vi.fn(),
  stopBot: vi.fn(),
  listBots: vi.fn(),
  sendToBot: vi.fn(),
  subscribeToBot: vi.fn(),
  botProviders: vi.fn(),
  checkBotProviders: vi.fn(),
  deleteBot: vi.fn(),
  onBotReport: vi.fn(),
  setBotProviderEnabled: vi.fn(),
  readBotAttachment: vi.fn(),
  botScreen: vi.fn(),
  saveBot: vi.fn(),
}))

vi.mock("open-bot-avatar/dom", () => ({
  mountAvatar: () => ({
    update: () => {},
    destroy: () => {},
  }),
}))

import { BotView } from "@/bots/bot-view"
import type { VoiceSettings } from "@/bots/calls-ipc"
import { voiceSettingsCacheStore } from "@/bots/calls-store"
import { botHistory, botProviders, subscribeToBot, type Bot, type StoredHistory } from "@/bots/ipc"
import { botsStore, resetBotHistoryCache, setCachedBotHistory, shownBotStore } from "@/bots/store"
import { placesStore } from "@/state/places"
import { settingsSectionStore, viewStore } from "@/state/view"

import { VoiceSection } from "./voice-section"

async function flush() {
  for (let i = 0; i < 6; i += 1) await Promise.resolve()
}

const MISTRAL_SETTINGS: VoiceSettings = {
  supported: true,
  enabled: true,
  ttsProvider: "mistral",
  sttProvider: "auto",
  fishVoiceId: null,
  fishModel: "s2.1-pro",
  elevenlabsVoiceId: null,
  elevenlabsModel: "eleven_flash_v2_5",
  mistralVoiceId: "en_paul_neutral",
  mistralModel: "voxtral-mini-tts-3",
  quietHoursEnabled: false,
  quietHoursStart: "22:00",
  quietHoursEnd: "08:00",
  maxCallDurationSecs: 600,
  defaultCooldownSecs: 300,
  hasFishApiKey: false,
  hasElevenlabsApiKey: false,
  hasOpenaiApiKey: false,
  hasMistralApiKey: true,
}

const DESKTOP_BOT: Bot = {
  id: 3,
  spec: {
    name: "OpsBot",
    avatar: { shape: "circle", color: "#38bdf8" },
    provider: "claude",
    model: "claude-sonnet-4-5",
    effort: null,
    soul: "",
    instructions: "",
  },
}

describe("VoiceSection Mistral TTS and Desktop Call button navigation", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    resetBotHistoryCache()
    placesStore.set({
      places: [
        {
          place: "host",
          label: "dev-server",
          status: { kind: "connected", daemonVersion: "1.5.0", display: true },
          sessions: [],
        },
      ],
      sessions: new Map(),
      displays: new Set(),
    })
    getVoiceSettingsMock.mockResolvedValue(MISTRAL_SETTINGS)
    saveVoiceSettingsMock.mockResolvedValue(MISTRAL_SETTINGS)
    listVoicesMock.mockResolvedValue([{ id: "en_paul_neutral", name: "Paul - Neutral", description: "en_us · male" }])
    testVoiceMock.mockResolvedValue({ mimeType: "audio/mpeg", base64: btoa("mp3") })
  })

  afterAll(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
    vi.unstubAllGlobals()
  })

  it("renders Mistral (Voxtral) settings, clears status message on playback error, and saves Mistral fields", async () => {
    playAudioClipMock.mockImplementation(
      (_clip: unknown, opts?: { onEnd?: () => void; onError?: (err: string) => void }) => {
        opts?.onError?.("Could not decode synthesized voice audio.")
        return () => {}
      },
    )

    const root = createRoot(harness.container as unknown as HTMLElement)
    try {
      await act(async () => {
        root.render(<VoiceSection />)
        await flush()
      })

      expect(harness.container.textContent).toContain("Mistral (Voxtral)")
      expect(harness.container.querySelector('[aria-label="Mistral API key"]')).not.toBeNull()
      const voiceIdInput = harness.container.querySelector('[aria-label="Voice ID"]')
      expect(voiceIdInput?.getAttribute("placeholder")).toBe("en_paul_neutral")
      expect(voiceIdInput?.value).toBe("en_paul_neutral")
      const modelInput = harness.container.querySelector('[aria-label="TTS model"]')
      expect(modelInput?.getAttribute("placeholder")).toBe("voxtral-mini-tts-3")
      expect(modelInput?.value).toBe("voxtral-mini-tts-3")

      const testButton = harness.container.querySelector("[data-voice-test]")
      expect(testButton).not.toBeNull()
      await act(async () => {
        testButton?.click()
        await flush()
      })

      expect(unlockCallAudioMock).toHaveBeenCalledTimes(1)
      expect(testVoiceMock).toHaveBeenCalledWith("host", "mistral", "en_paul_neutral", "voxtral-mini-tts-3")
      expect(harness.container.textContent).toContain("Could not decode synthesized voice audio.")
      expect(harness.container.textContent).not.toContain("Test voice played.")
      expect(harness.container.textContent).not.toContain("Playing test clip")

      const saveButton = harness.container.querySelector("[data-voice-save]")
      await act(async () => {
        saveButton?.click()
        await flush()
      })
      expect(saveVoiceSettingsMock).toHaveBeenCalledWith(
        "host",
        expect.objectContaining({
          ttsProvider: "mistral",
          mistralVoiceId: "en_paul_neutral",
          mistralModel: "voxtral-mini-tts-3",
        }),
      )
    } finally {
      await act(async () => {
        root.unmount()
        await flush()
      })
    }
  })

  it("keeps the Desktop bot Call button visible when voice is unconfigured and navigates to Settings > Voice", async () => {
    voiceSettingsCacheStore.set(new Map())
    viewStore.set("bots")
    settingsSectionStore.set("skill")
    botsStore.set(
      new Map([
        [
          "host",
          {
            bots: [{ bot: DESKTOP_BOT, replying: false }],
            providers: [{ id: "claude", label: "Claude", restricted: false, status: { state: "ready" }, efforts: [] }],
            error: null,
            providersError: null,
          },
        ],
      ]),
    )
    shownBotStore.set({ place: "host", bot: DESKTOP_BOT.id })
    setCachedBotHistory("host", DESKTOP_BOT.id, { messages: [], replying: null })
    vi.mocked(botProviders).mockResolvedValue([
      { id: "claude", label: "Claude", restricted: false, status: { state: "ready" }, efforts: [] },
    ])
    vi.mocked(botHistory).mockResolvedValue({ messages: [], replying: null } satisfies StoredHistory)
    vi.mocked(subscribeToBot).mockResolvedValue(false)

    const root = createRoot(harness.container as unknown as HTMLElement)
    try {
      await act(async () => {
        root.render(<BotView />)
        await flush()
      })

      const callButton = harness.container.querySelector('[data-bot-action="call-bot"]')
      expect(callButton).not.toBeNull()
      expect(callButton?.getAttribute("aria-label")).toBe("Set up voice calls")

      act(() => {
        callButton?.click()
      })

      expect(settingsSectionStore.get()).toBe("voice")
      expect(viewStore.get()).toBe("settings")
    } finally {
      await act(async () => {
        root.unmount()
        await flush()
      })
    }
  })

  it("keeps Fish Audio and ElevenLabs editable in Calls v1 compatibility mode with an inline update notice", async () => {
    const compatSettings: VoiceSettings = {
      ...MISTRAL_SETTINGS,
      ttsProvider: "fish-audio",
      sttProvider: "auto",
      fishVoiceId: "fish-legacy-1",
      hasFishApiKey: true,
      hasMistralApiKey: false,
      protocolWarning: {
        family: "calls",
        client: 2,
        daemon: 1,
        update: "daemon",
        compatibilityMode: true,
        message:
          "Voice calls are running in v1 compatibility mode (app v2). Update this daemon to enable newer features such as Mistral TTS.",
      },
    }
    getVoiceSettingsMock.mockResolvedValue(compatSettings)
    saveVoiceSettingsMock.mockResolvedValue(compatSettings)

    const root = createRoot(harness.container as unknown as HTMLElement)
    try {
      await act(async () => {
        root.render(<VoiceSection />)
        await flush()
      })

      const notice = harness.container.querySelector('[data-voice-compatibility-notice="host"]')
      expect(notice).not.toBeNull()
      expect(notice?.textContent).toContain("v1 compatibility mode")
      expect(notice?.textContent).toContain("Open Updates")

      const mistralKeyInput = harness.container.querySelector('[aria-label="Mistral API key"]')
      expect(mistralKeyInput).not.toBeNull()
      expect(mistralKeyInput?.getAttribute("disabled")).toBeNull()

      const saveButton = harness.container.querySelector("[data-voice-save]")
      expect(saveButton).not.toBeNull()
      await act(async () => {
        saveButton?.click()
        await flush()
      })
      expect(saveVoiceSettingsMock).toHaveBeenCalledWith(
        "host",
        expect.objectContaining({
          ttsProvider: "fish-audio",
          fishVoiceId: "fish-legacy-1",
        }),
      )
    } finally {
      await act(async () => {
        root.unmount()
        await flush()
      })
    }
  })
})
