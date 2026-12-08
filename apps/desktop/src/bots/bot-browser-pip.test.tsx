import type { MouseEvent, ReactElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

import { BotBrowserPip } from "./bot-browser-pip"

type ButtonProps = { onClick: () => void; onMouseDown: (event: MouseEvent) => void }

function buttonProps(onOpen: () => void): ButtonProps {
  return (BotBrowserPip({ onOpen }) as ReactElement<ButtonProps>).props
}

describe("BotBrowserPip", () => {
  it("renders an accessible button miniature of a browser window", () => {
    const html = renderToStaticMarkup(<BotBrowserPip onOpen={() => {}} />)

    expect(html).toContain("<button")
    expect(html).toContain('type="button"')
    expect(html).toContain('aria-label="Open agent browser"')
    expect(html).toContain("Open browser")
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
