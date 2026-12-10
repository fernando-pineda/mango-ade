import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { Combobox, ComboboxInput } from "./combobox"

describe("ComboboxInput", () => {
  it("renders the BoardUI field without a leading slot", () => {
    const html = renderToStaticMarkup(
      <Combobox items={["alpha", "beta"]} open value={null}>
        <ComboboxInput aria-label="Pick item" placeholder="Filter..." />
      </Combobox>,
    )

    expect(html).toContain('data-slot="combobox-field"')
    expect(html).toContain('data-slot="combobox-input"')
    expect(html).toContain('aria-label="Pick item"')
    expect(html).toContain('placeholder="Filter..."')
  })

  it("puts the leading slot inside the field before the input", () => {
    const html = renderToStaticMarkup(
      <Combobox items={["alpha", "beta"]} open value={null}>
        <ComboboxInput aria-label="Search" leadingSlot={<span data-test-icon="search" />} placeholder="Search..." />
      </Combobox>,
    )

    const field = html.indexOf('data-slot="combobox-field"')
    const icon = html.indexOf('data-test-icon="search"')
    const input = html.indexOf('data-slot="combobox-input"')
    expect(field).toBeGreaterThanOrEqual(0)
    expect(icon).toBeGreaterThan(field)
    expect(input).toBeGreaterThan(icon)
    expect(html).toContain('aria-label="Search"')
    expect(html).toContain('placeholder="Search..."')
  })
})
