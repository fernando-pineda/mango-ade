// @vitest-environment jsdom
import type { CSSProperties } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, describe, expect, it, vi } from "vitest"

import { codeDocument, codeRuntime, cssVariables, frameKey, FRAME_SHELL, registerCodeFrame, themeVariables } from "./code-frames"
import { NodeView } from "./node-view"
import { indexNodes } from "./tree"
import type { DesignNode } from "./types"

const runtime = { tailwind: "mangodesign://localhost/assets/tw.js", lucide: "mangodesign://localhost/assets/lucide.js" }

function code(id: string, source: string): DesignNode {
  return { id, parent: null, name: id, kind: "code", x: 0, y: 0, width: 24, height: 24, visible: true, locked: false, style: { fill: null, stroke: null, radius: 0, opacity: 1 }, frame: null, layout: null, text: null, code: { language: "html", source }, component: null, asset: null }
}

afterEach(() => {
  document.head.innerHTML = ""
  document.body.innerHTML = ""
})

describe("code previews", () => {
  it("renders a pure svg inline and transparent instead of an iframe or source dump", () => {
    const icon = code("home", '<svg width="24" height="24" viewBox="0 0 24 24"><path d="M3 10l9-7 9 7" stroke="#fff" onclick="x()"/></svg>')
    const html = renderToStaticMarkup(<NodeView slot={null} index={indexNodes([icon])} live node={icon} page={1} />)
    expect(html).toContain("data-code-svg")
    expect(html).toContain('<path d="M3 10l9-7 9 7" stroke="#fff"></path>')
    expect(html).not.toMatch(/<iframe|<pre|bg-white|onclick/)
  })

  it("adds Tailwind, icons, theme and tokens to the preview document only when used", () => {
    const plain = codeDocument('<div style="color:red">x</div>', { dark: false, vars: "--ds-color-brand:#f60;" }, runtime)
    expect(plain).toContain('<html class="light">')
    expect(plain).toContain("color-scheme:light;--ds-color-brand:#f60;")
    expect(plain).toContain("background:transparent")
    expect(plain).not.toContain(runtime.tailwind)
    expect(plain).not.toContain(runtime.lucide)
    const rich = codeDocument('<div class="grid dark:bg-black"><i data-lucide="house"></i></div>', { dark: true, vars: "" }, runtime)
    expect(rich).toContain('<html class="dark">')
    expect(rich).toContain("color-scheme:dark")
    expect(rich).toContain(`<script src="${runtime.tailwind}"></script>`)
    expect(rich).toContain("@custom-variant dark (&:where(.dark, .dark *));")
    expect(rich).toContain(`<script src="${runtime.lucide}"></script><script>lucide.createIcons()</script>`)
    expect(rich.indexOf("data-lucide")).toBeLessThan(rich.indexOf("lucide.createIcons"))
  })

  it("resolves runtime assets against the app origin outside the desktop shell", () => {
    const resolved = codeRuntime()
    expect(resolved.tailwind).toMatch(/^http:\/\/localhost(:\d+)?\/.+/)
    expect(resolved.lucide).toMatch(/lucide/)
  })

  it("reads app theme variables and token styles as css text", () => {
    const style = document.createElement("style")
    style.textContent = ":root{--color-text-primary:#111;--unrelated:1px}.dark{--color-text-primary:#eee}"
    document.head.append(style)
    expect(themeVariables(false)).toBe("--color-text-primary:#111;")
    expect(themeVariables(true)).toBe("--color-text-primary:#eee;")
    expect(cssVariables({ "--ds-color-brand": "#ff6b00", "--ds-space-md": "16px", color: "red" } as CSSProperties)).toBe("--ds-color-brand:#ff6b00;--ds-space-md:16px;")
  })

  it("answers only the registered sandboxed frame, once per second", () => {
    const frame = { postMessage: vi.fn() }
    const stranger = { postMessage: vi.fn() }
    const stop = registerCodeFrame(frame as unknown as Window, "<p>hi</p>")
    const ready = (source: unknown, origin = "null") => {
      window.dispatchEvent(new MessageEvent("message", { data: { type: "mango-design:ready" }, origin, source: source as Window }))
    }
    ready(frame, "https://evil.test")
    ready(stranger)
    expect(frame.postMessage).not.toHaveBeenCalled()
    expect(stranger.postMessage).not.toHaveBeenCalled()
    ready(frame)
    ready(frame)
    expect(frame.postMessage).toHaveBeenCalledTimes(1)
    expect(frame.postMessage).toHaveBeenCalledWith({ type: "mango-design:render", html: "<p>hi</p>" }, "*")
    stop()
  })

  it("ships a shell that renders once from its parent", () => {
    expect(FRAME_SHELL).toContain('event.source!==parent')
    expect(FRAME_SHELL).toContain("removeEventListener")
    expect(FRAME_SHELL).toContain('parent.postMessage({type:"mango-design:ready"},"*")')
    expect(frameKey("a")).not.toBe(frameKey("b"))
  })
})
