// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/app", () => ({ exit: vi.fn(() => Promise.resolve()), onBackButtonPress: vi.fn() }))

import { Modal, ModalBody } from "@/components/base/modal/modal"

import { handleBack } from "./mobile-back"

describe("Android back on the app's modal", () => {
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

  it("closes an open Modal instead of leaving the app", async () => {
    const onOpenChange = vi.fn()
    await act(async () => {
      root.render(
        <Modal isOpen onOpenChange={onOpenChange}>
          <ModalBody>Task details</ModalBody>
        </Modal>,
      )
      await new Promise((resolve) => setTimeout(resolve, 0))
    })

    let outcome = ""
    act(() => {
      outcome = handleBack(document, false)
    })

    expect(outcome).toBe("dismissed")
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })
})
