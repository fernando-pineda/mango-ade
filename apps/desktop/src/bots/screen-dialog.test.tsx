import type { ReactNode } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, describe, expect, it, vi } from "vitest"

import { controlStore } from "@/state/display-control"

import type { Bot } from "./ipc"
import { ScreenDialog } from "./screen-dialog"

type OpenChange = (open: boolean, details: { reason: string; cancel: () => void }) => void

const dialog = vi.hoisted(() => ({ onOpenChange: null as OpenChange | null }))

vi.mock("@base-ui/react/dialog", () => {
  const Pass = ({ children }: { children?: ReactNode }) => <div>{children}</div>
  return {
    Dialog: {
      Root: ({ children, onOpenChange }: { children: ReactNode; onOpenChange: OpenChange }) => {
        dialog.onOpenChange = onOpenChange
        return <div>{children}</div>
      },
      Portal: Pass,
      Backdrop: Pass,
      Viewport: Pass,
      Popup: Pass,
      Title: ({ children }: { children: ReactNode }) => <h2>{children}</h2>,
      Description: Pass,
    },
  }
})

vi.mock("@/display/display-viewer", () => ({
  DisplayViewer: ({ target }: { target: unknown }) => <output>{JSON.stringify(target)}</output>,
}))

const bot = { id: 7, spec: { name: "Mango" } } as Bot

function render(onOpenChange: (open: boolean) => void) {
  const html = renderToStaticMarkup(<ScreenDialog open place="host" bot={bot} onOpenChange={onOpenChange} />)
  const close = (reason: string) => {
    const cancel = vi.fn()
    dialog.onOpenChange?.(false, { reason, cancel })
    return cancel
  }
  return { html, close }
}

describe("ScreenDialog", () => {
  afterEach(() => {
    controlStore.set(false)
  })

  it("watches the bot's own display", () => {
    const { html } = render(() => {})

    expect(html).toContain("Mango&#x27;s screen")
    expect(html).toContain(JSON.stringify({ kind: "bot", place: "host", bot: 7 }).replaceAll('"', "&quot;"))
  })

  it("closes on escape while the owner is only watching", () => {
    const onOpenChange = vi.fn()
    const { close } = render(onOpenChange)

    const cancel = close("escape-key")

    expect(cancel).not.toHaveBeenCalled()
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it("keeps escape for the bot's screen while the owner is in control", () => {
    controlStore.set(true)
    const onOpenChange = vi.fn()
    const { close } = render(onOpenChange)

    const cancel = close("escape-key")

    expect(cancel).toHaveBeenCalled()
    expect(onOpenChange).not.toHaveBeenCalled()
  })

  it("still closes from the close button while the owner is in control", () => {
    controlStore.set(true)
    const onOpenChange = vi.fn()
    const { close } = render(onOpenChange)

    close("close-press")

    expect(onOpenChange).toHaveBeenCalledWith(false)
  })
})
