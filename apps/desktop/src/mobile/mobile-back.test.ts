// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/app", () => ({ exit: vi.fn(() => Promise.resolve()), onBackButtonPress: vi.fn() }))

import { exit } from "@tauri-apps/api/app"

import { handleBack, onAndroidBack, pushBackLayer } from "./mobile-back"

describe("Android back button", () => {
  const releases: (() => void)[] = []

  afterEach(() => {
    for (const release of releases.splice(0)) release()
    document.body.innerHTML = ""
    vi.mocked(exit).mockClear()
  })

  it("dismisses the topmost dialog with Escape before anything else", () => {
    const close = vi.fn()
    releases.push(pushBackLayer(close))
    document.body.innerHTML = '<div role="dialog" id="first"></div><div role="alertdialog" id="second"></div>'
    const keys: string[] = []
    document.getElementById("second")?.addEventListener("keydown", (event) => keys.push(event.key))
    document.getElementById("first")?.addEventListener("keydown", () => keys.push("first"))

    expect(handleBack(document, true)).toBe("dismissed")
    expect(keys).toEqual(["Escape"])
    expect(close).not.toHaveBeenCalled()
  })

  it("sends Escape to the focused control inside the topmost overlay, such as a search field or a select list", () => {
    document.body.innerHTML = '<div role="dialog"><input id="search" /></div><div data-trigger="Select"><div role="listbox"><div role="option" tabindex="-1" id="option"></div></div></div>'
    const keys: string[] = []
    const option = document.getElementById("option")
    option?.addEventListener("keydown", (event) => keys.push("option:" + event.key))
    document.getElementById("search")?.addEventListener("keydown", (event) => keys.push("search:" + event.key))
    option?.focus()

    expect(handleBack(document, false)).toBe("dismissed")
    expect(keys).toEqual(["option:Escape"])
  })

  it("closes open drawers newest first, then defers to history and finally exits", () => {
    const drawer = vi.fn()
    const sheet = vi.fn()
    releases.push(pushBackLayer(drawer), pushBackLayer(sheet))

    expect(handleBack(document, false)).toBe("dismissed")
    expect(sheet).toHaveBeenCalledOnce()
    expect(drawer).not.toHaveBeenCalled()
    expect(handleBack(document, false)).toBe("dismissed")
    expect(drawer).toHaveBeenCalledOnce()
    expect(handleBack(document, true)).toBe("history")
    expect(handleBack(document, false)).toBe("exit")
  })

  it("forgets a layer once its owner closes it", () => {
    const drawer = vi.fn()
    pushBackLayer(drawer)()

    expect(handleBack(document, false)).toBe("exit")
    expect(drawer).not.toHaveBeenCalled()
  })

  it("leaves the app only when nothing is left to close", () => {
    const back = vi.spyOn(window.history, "back").mockImplementation(() => undefined)
    onAndroidBack({ canGoBack: true })
    expect(back).toHaveBeenCalledOnce()
    expect(exit).not.toHaveBeenCalled()
    onAndroidBack({ canGoBack: false })
    expect(exit).toHaveBeenCalledWith(0)
    back.mockRestore()
  })
})
