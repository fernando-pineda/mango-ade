// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { QuoteJumpContext, QuotedReply, ReplyPreview, SwipeToReply } from "./chat-bubble"

function pointer(type: string, pointerType: string, x: number, y: number): Event {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y })
  Object.defineProperty(event, "pointerType", { value: pointerType })
  return event
}

let root: Root
let host: HTMLDivElement

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => {
    root.unmount()
  })
  host.remove()
})

describe("ReplyPreview", () => {
  const target = { messageId: 4, author: "Ada", excerpt: "ship it on Friday" }

  it("shows who is quoted and what, and cancels with the button or Escape", () => {
    const onCancel = vi.fn()
    act(() => {
      root.render(<ReplyPreview target={target} onCancel={onCancel} />)
    })
    expect(host.querySelector("[data-reply-preview]")?.textContent).toContain("Adaship it on Friday")
    act(() => {
      host.querySelector<HTMLElement>("[data-reply-cancel]")?.click()
    })
    expect(onCancel).toHaveBeenCalledTimes(1)
    act(() => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
    })
    expect(onCancel).toHaveBeenCalledTimes(2)
  })

  it("leaves an Escape that something else already handled alone", () => {
    const onCancel = vi.fn()
    act(() => {
      root.render(<ReplyPreview target={target} onCancel={onCancel} />)
    })
    const handled = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })
    handled.preventDefault()
    act(() => {
      document.dispatchEvent(handled)
    })
    expect(onCancel).not.toHaveBeenCalled()
  })
})

describe("QuotedReply", () => {
  it("jumps to the quoted message when it is pressed", () => {
    const jump = vi.fn()
    act(() => {
      root.render(
        <QuoteJumpContext value={jump}>
          <QuotedReply reply={{ messageId: 9, author: "Bob", excerpt: "hello" }} />
        </QuoteJumpContext>,
      )
    })
    act(() => {
      host.querySelector<HTMLElement>("[data-quoted-reply]")?.click()
    })
    expect(jump).toHaveBeenCalledWith(9)
  })
})

describe("SwipeToReply", () => {
  const swipe = (pointerType: string, moves: [number, number][], onReply = vi.fn()) => {
    act(() => {
      root.render(
        <SwipeToReply onReply={onReply}>
          <p data-message>hello</p>
        </SwipeToReply>,
      )
    })
    const area = host.querySelector<HTMLElement>("[data-swipe-reply]") as HTMLElement
    act(() => {
      area.dispatchEvent(pointer("pointerdown", pointerType, 100, 100))
    })
    for (const [x, y] of moves) {
      act(() => {
        area.dispatchEvent(pointer("pointermove", pointerType, x, y))
      })
    }
    const moved = host.querySelector<HTMLElement>("[data-swipe-reply] > div")?.style.transform ?? ""
    const last = moves.at(-1) ?? [100, 100]
    act(() => {
      area.dispatchEvent(pointer("pointerup", pointerType, last[0], last[1]))
    })
    return { onReply, moved }
  }

  it("replies after a horizontal pull past the threshold and pulls the bubble with resistance, capped", () => {
    const { onReply, moved } = swipe("touch", [[130, 102], [260, 104]])
    expect(moved).toBe("translateX(64px)")
    expect(onReply).toHaveBeenCalledTimes(1)
    expect(host.querySelector<HTMLElement>("[data-swipe-reply] > div")?.style.transform).toBe("translateX(0px)")
  })

  it("does not reply for a short pull, a leftward pull or a mouse drag", () => {
    expect(swipe("touch", [[150, 101]]).onReply).not.toHaveBeenCalled()
    expect(swipe("touch", [[20, 100]]).onReply).not.toHaveBeenCalled()
    expect(swipe("mouse", [[260, 100]]).onReply).not.toHaveBeenCalled()
  })

  it("leaves a mostly vertical gesture to the scrolling transcript", () => {
    const { onReply, moved } = swipe("touch", [[112, 140], [260, 150]])
    expect(moved).toBe("translateX(0px)")
    expect(onReply).not.toHaveBeenCalled()
  })

  it("renders its children untouched when the message cannot be replied to", () => {
    act(() => {
      root.render(
        <SwipeToReply onReply={undefined}>
          <p data-message>hello</p>
        </SwipeToReply>,
      )
    })
    expect(host.querySelector("[data-swipe-reply]")).toBeNull()
    expect(host.querySelector("[data-message]")?.textContent).toBe("hello")
  })
})
