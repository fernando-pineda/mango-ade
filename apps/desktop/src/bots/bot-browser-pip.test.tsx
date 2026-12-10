import type { MouseEvent, ReactElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

import { BrowserPipWindow } from "./bot-browser-pip"

type ButtonProps = { onClick: () => void; onMouseDown: (event: MouseEvent) => void }

const canvas = { current: null }

function buttonProps(onOpen: () => void): ButtonProps {
  return (BrowserPipWindow({ onOpen, canvas, live: false, page: null }) as ReactElement<ButtonProps>).props
}

describe("BrowserPipWindow", () => {
  it("renders an accessible button miniature of a browser window", () => {
    const html = renderToStaticMarkup(<BrowserPipWindow canvas={canvas} live={false} page={null} onOpen={() => {}} />)

    expect(html).toContain("<button")
    expect(html).toContain('type="button"')
    expect(html).toContain('aria-label="Open agent browser"')
    expect(html).toContain('data-bot-browser-pip="idle"')
    expect(html).toContain("Open browser")
    expect(html).toContain(">Browser<")
    expect(html).not.toContain("data-live-dot")
  })

  it("shows a live badge and the page host while the agent browser streams", () => {
    const page = { title: "Example Domain", url: "https://www.example.com/path?q=1" }

    const html = renderToStaticMarkup(<BrowserPipWindow canvas={canvas} live page={page} onOpen={() => {}} />)

    expect(html).toContain('data-bot-browser-pip="live"')
    expect(html).toContain("data-live-dot")
    expect(html).toContain(">www.example.com<")
    expect(html).toContain("<canvas")
  })

  it("falls back to the page title when the page has no host", () => {
    const page = { title: "New Tab", url: "about:blank" }

    const html = renderToStaticMarkup(<BrowserPipWindow canvas={canvas} live page={page} onOpen={() => {}} />)

    expect(html).toContain(">New Tab<")
  })

  it("opens the browser dialog when pressed", () => {
    const onOpen = vi.fn()

    buttonProps(onOpen).onClick()

    expect(onOpen).toHaveBeenCalledTimes(1)
  })

  it("keeps keyboard focus on the terminal when pressed with the pointer", () => {
    const preventDefault = vi.fn()

    buttonProps(() => {}).onMouseDown({ preventDefault } as unknown as MouseEvent)

    expect(preventDefault).toHaveBeenCalledTimes(1)
  })
})
