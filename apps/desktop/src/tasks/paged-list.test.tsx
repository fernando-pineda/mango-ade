import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { firstPage, nextPage, PAGE_SIZE, pageFor, pagedCount, pageWindow, usePagedList } from "./paged-list"

const items = Array.from({ length: 100 }, (_, index) => ({ key: `host:${String(index + 1)}` }))
const keys = (list: readonly { key: string }[]) => list.map((item) => item.key)
const at = (position: number) => items[position - 1]?.key

function Probe({ pinned }: { pinned?: string }) {
  const { shown, next } = usePagedList(items, "a", pinned)
  return <p data-next={next?.key}>{keys(shown).join(",")}</p>
}

describe("paged list", () => {
  it("shows one page and points at the first hidden item", () => {
    const { shown, next } = pageWindow(items, firstPage("a"))
    expect(shown).toHaveLength(PAGE_SIZE)
    expect(shown.at(-1)?.key).toBe(at(PAGE_SIZE))
    expect(next?.key).toBe(at(PAGE_SIZE + 1))
  })

  it("grows one page at a time and stops once every item is shown", () => {
    let page = firstPage("a")
    const sizes: number[] = []
    while (pageWindow(items, page).next !== undefined) {
      page = nextPage(page)
      sizes.push(pageWindow(items, page).shown.length)
    }
    expect(sizes).toEqual([40, 60, 80, 100])
    expect(pageWindow(items, page).next).toBeUndefined()
    expect(pageWindow(items, nextPage(page)).shown).toHaveLength(100)
  })

  it("keeps a short list whole with nothing left to load", () => {
    const { shown, next } = pageWindow(items.slice(0, 5), firstPage("a"))
    expect(shown).toHaveLength(5)
    expect(next).toBeUndefined()
  })

  it("keeps the page for the same key and restarts for a new key", () => {
    const grown = nextPage(nextPage(firstPage("a")))
    expect(pageFor(grown, "a")).toBe(grown)
    expect(pageFor(grown, "b")).toEqual(firstPage("b"))
    expect(pageFor(pageFor(grown, "b"), "a")).toEqual(firstPage("a"))
  })

  it("never counts fewer items than the pinned task needs and grows from what is shown", () => {
    const page = firstPage("a")
    expect(pagedCount(items, page)).toBe(PAGE_SIZE)
    expect(pagedCount(items, page, at(5))).toBe(PAGE_SIZE)
    expect(pagedCount(items, page, at(60))).toBe(60)
    expect(pagedCount(items, page, "host:9999")).toBe(PAGE_SIZE)
    expect(nextPage({ key: "a", count: pagedCount(items, page, at(60)) }).count).toBe(60 + PAGE_SIZE)
  })

  it("renders one page by default and keeps a pinned task rendered", () => {
    expect(renderToStaticMarkup(<Probe />)).toBe(`<p data-next="${String(at(PAGE_SIZE + 1))}">${keys(items.slice(0, PAGE_SIZE)).join(",")}</p>`)
    const pinned = renderToStaticMarkup(<Probe pinned={at(PAGE_SIZE + 1)} />)
    expect(pinned).toContain(`,${String(at(PAGE_SIZE + 1))}</p>`)
    expect(pinned).toContain(`data-next="${String(at(PAGE_SIZE + 2))}"`)
    expect(renderToStaticMarkup(<Probe pinned="host:9999" />)).toContain(`data-next="${String(at(PAGE_SIZE + 1))}"`)
  })
})
