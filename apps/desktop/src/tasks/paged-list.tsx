import { startTransition, useCallback, useEffect, useRef, useState } from "react"

export const PAGE_SIZE = 20

const PRELOAD_MARGIN = "0px 0px 320px 0px"

export type Page = { key: string; count: number }

export function firstPage(key: string): Page {
  return { key, count: PAGE_SIZE }
}

export function pageFor(page: Page, key: string): Page {
  return page.key === key ? page : firstPage(key)
}

export function nextPage(page: Page): Page {
  return { key: page.key, count: page.count + PAGE_SIZE }
}

export function pagedCount(items: readonly { key: string }[], page: Page, pinned?: string): number {
  return Math.max(page.count, items.findIndex((item) => item.key === pinned) + 1)
}

export function pageWindow<T>(items: readonly T[], page: Page): { shown: T[]; next: T | undefined } {
  return { shown: items.slice(0, page.count), next: items.at(page.count) }
}

export function usePagedList<T extends { key: string }>(items: readonly T[], key: string, pinned?: string) {
  const [stored, setStored] = useState(() => firstPage(key))
  const reset = pageFor(stored, key)
  if (reset !== stored) setStored(reset)
  const count = pagedCount(items, reset, pinned)
  const loadMore = useCallback(() => {
    startTransition(() => {
      setStored(nextPage({ key, count }))
    })
  }, [key, count])
  return { ...pageWindow(items, { key, count }), count, loadMore }
}

export function LoadMoreSentinel({ onVisible }: { onVisible: () => void }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const element = ref.current
    if (element === null) return
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) onVisible()
      },
      { root: element.closest<HTMLElement>("[data-paged-scroll]"), rootMargin: PRELOAD_MARGIN },
    )
    observer.observe(element)
    return () => {
      observer.disconnect()
    }
  }, [onVisible])
  return <div ref={ref} aria-hidden className="h-px shrink-0" data-load-more="" />
}
