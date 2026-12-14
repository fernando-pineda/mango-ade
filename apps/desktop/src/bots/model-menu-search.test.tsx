// @vitest-environment jsdom
import { act, type ComponentProps, type ReactElement } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { ModelMenu, ModelSettingsPanel, type MenuChoice } from "@/components/application/ai-chat/ai-chat-menus"

const MODELS: MenuChoice[] = [
  { id: "cloud-a/global.vendor.large-5", name: "Cloud A / Global Vendor Large 5", description: null },
  { id: "cloud-a/eu.vendor.small-5", name: "Cloud A / EU Vendor Small 5", description: null },
  { id: "hub/free-model", name: "Hub / Free Model", description: null },
]

let root: Root
let host: HTMLDivElement

beforeEach(() => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true)
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => {
    root.unmount()
  })
  document.body.innerHTML = ""
})

function find(selector: string) {
  const node = document.querySelector<HTMLElement>(selector)
  if (node === null) throw new Error(`missing ${selector}`)
  return node
}

function search() {
  const input = find('input[aria-label="Search models"]')
  if (!(input instanceof HTMLInputElement)) throw new Error("search is not an input")
  return input
}

function click(selector: string) {
  act(() => {
    find(selector).click()
  })
}

function render(element: ReactElement) {
  act(() => {
    root.render(element)
  })
}

function panel(props: Partial<ComponentProps<typeof ModelSettingsPanel>> = {}) {
  render(<ModelSettingsPanel effort={null} efforts={[]} model={null} models={MODELS} onEffortChange={vi.fn()} onModelChange={vi.fn()} {...props} />)
}

function type(value: string) {
  const input = search()
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value)
    input.dispatchEvent(new Event("input", { bubbles: true }))
  })
}

function options() {
  return [...document.querySelectorAll<HTMLElement>("[data-model-option]")].map((node) => node.dataset.modelOption)
}

describe("model search", () => {
  it("filters the list while typing and shows an empty state when nothing matches", () => {
    panel()
    expect(options()).toHaveLength(3)

    type("cloud-a small")
    expect(options()).toEqual(["cloud-a/eu.vendor.small-5"])

    type("nothing here")
    expect(options()).toEqual([])
    expect(find("[data-model-empty]").textContent).toBe("No matching models")
  })

  it("clears the query from the clear button", () => {
    panel()
    type("hub")
    expect(options()).toEqual(["hub/free-model"])
    click('button[aria-label="Clear search"]')
    expect(options()).toHaveLength(3)
    expect(search().value).toBe("")
  })

  it("selects a model from the filtered list", () => {
    const onModelChange = vi.fn()
    panel({ model: "hub/free-model", onModelChange })
    type("global")
    click('[data-model-option="cloud-a/global.vendor.large-5"]')
    expect(onModelChange).toHaveBeenCalledWith("cloud-a/global.vendor.large-5")
  })

  it("starts each opening of the menu with an empty search", () => {
    render(<ModelMenu effort={null} efforts={[]} model={null} models={MODELS} onEffortChange={vi.fn()} onModelChange={vi.fn()} />)
    click("[data-model-menu]")
    type("hub")
    expect(options()).toEqual(["hub/free-model"])

    click('[data-model-option="hub/free-model"]')
    expect(document.querySelector('input[aria-label="Search models"]')).toBeNull()

    click("[data-model-menu]")
    expect(search().value).toBe("")
    expect(options()).toHaveLength(3)
  })
})
