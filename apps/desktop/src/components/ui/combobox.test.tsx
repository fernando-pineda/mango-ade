import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { Combobox, ComboboxInput } from "./combobox"

describe("ComboboxInput", () => {
  it("renders standard shadcn Input when no leadingSlot is passed", () => {
    const html = renderToStaticMarkup(
      <Combobox items={["alpha", "beta"]} open value={null}>
        <ComboboxInput aria-label="Pick item" placeholder="Filter..." />
      </Combobox>,
    )

    expect(html).toContain('data-slot="combobox-input"')
    expect(html).toContain('aria-label="Pick item"')
    expect(html).toContain('placeholder="Filter..."')
    expect(html).not.toContain('data-slot="input-group"')
    expect(html).not.toContain("halo-input")
  })

  it("wraps InputGroupInput with inline-start InputGroupAddon when leadingSlot is passed", () => {
    const html = renderToStaticMarkup(
      <Combobox items={["alpha", "beta"]} open value={null}>
        <ComboboxInput aria-label="Search" leadingSlot={<span data-test-icon="search" />} placeholder="Search..." />
      </Combobox>,
    )

    expect(html).toContain('data-slot="input-group"')
    expect(html).toContain('data-slot="input-group-addon"')
    expect(html).toContain('data-align="inline-start"')
    expect(html).toContain('data-test-icon="search"')
    expect(html).toContain('data-slot="input-group-control"')
    expect(html).toContain('aria-label="Search"')
    expect(html).toContain('placeholder="Search..."')
  })
})