import * as React from "react"
import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import {
  MessageScroller as MessageScrollerPrimitive,
  useMessageScroller as useMessageScrollerPrimitive,
  useMessageScrollerScrollable,
  useMessageScrollerVisibility,
} from "@shadcn/react/message-scroller"
import { cn } from "@/lib/utils"

import { ArrowDownIcon } from "@/components/animate-ui/icons/arrow-down"
import { Button } from "@/components/ui/button"

const DEFAULT_SCROLL_EDGE_THRESHOLD = 16
const SCROLL_EPSILON = 0.5
const TOUCH_UPWARD_DELTA = 1

type ScrollToEndFn = ReturnType<typeof useMessageScrollerPrimitive>["scrollToEnd"]

type StickContextValue = {
  enabled: boolean
  stickRef: React.MutableRefObject<boolean>
  threshold: number
  viewportRef: React.MutableRefObject<HTMLDivElement | null>
  contentRef: React.MutableRefObject<HTMLDivElement | null>
  lastScrollTopRef: React.MutableRefObject<number>
  smoothScrollingRef: React.MutableRefObject<boolean>
  pendingSmoothScrollRef: React.MutableRefObject<boolean>
  intentionalScrollRef: React.MutableRefObject<boolean>
  touchYRef: React.MutableRefObject<number | null>
  setStickImmediate: (next: boolean) => void
  requestStickToBottom: (behavior: ScrollBehavior, scrollToEnd: ScrollToEndFn) => void
  runIntentionalScroll: (fn: () => void) => void
}

const StickContext = React.createContext<StickContextValue | null>(null)
const StickValueContext = React.createContext<boolean>(false)

function mergeRefs<T>(
  ...refs: Array<React.Ref<T> | undefined>
): React.RefCallback<T> {
  return (value) => {
    const cleanups: Array<() => void> = []
    for (const ref of refs) {
      if (typeof ref === "function") {
        const result = ref(value)
        if (typeof result === "function") cleanups.push(result)
      } else if (ref && "current" in ref) {
        ;(ref as React.MutableRefObject<T | null>).current = value
      }
    }
    if (cleanups.length === 0) return
    return () => {
      for (const cleanup of cleanups) cleanup()
    }
  }
}

function collapseSpacer(content: HTMLDivElement | null): void {
  const spacer = content?.querySelector<HTMLElement>("[data-message-scroller-spacer]")
  if (!spacer || spacer.hidden) return
  spacer.hidden = true
  spacer.style.height = ""
  spacer.style.marginTop = ""
}

function isUpwardKey(event: React.KeyboardEvent<HTMLDivElement>): boolean {
  return (
    event.key === "ArrowUp" ||
    event.key === "PageUp" ||
    event.key === "Home" ||
    (event.key === " " && event.shiftKey)
  )
}

function MessageScrollerProvider({
  autoScroll = false,
  scrollEdgeThreshold = DEFAULT_SCROLL_EDGE_THRESHOLD,
  children,
  ...props
}: React.ComponentProps<typeof MessageScrollerPrimitive.Provider>) {
  const enabled = Boolean(autoScroll)
  const [stick, setStick] = useState(enabled)
  const stickRef = useRef(enabled)
  const viewportRef = useRef<HTMLDivElement | null>(null)
  const contentRef = useRef<HTMLDivElement | null>(null)
  const lastScrollTopRef = useRef(0)
  const smoothScrollingRef = useRef(false)
  const pendingSmoothScrollRef = useRef(false)
  const intentionalScrollRef = useRef(false)
  const touchYRef = useRef<number | null>(null)

  const setStickImmediate = useCallback((next: boolean) => {
    stickRef.current = next
    setStick(next)
  }, [])

  useEffect(() => {
    smoothScrollingRef.current = false
    pendingSmoothScrollRef.current = false
    setStickImmediate(enabled)
  }, [enabled, setStickImmediate])

  const runIntentionalScroll = useCallback((fn: () => void) => {
    intentionalScrollRef.current = true
    try {
      fn()
    } finally {
      intentionalScrollRef.current = false
    }
  }, [])

  const requestStickToBottom = useCallback(
    (behavior: ScrollBehavior, scrollToEnd: ScrollToEndFn) => {
      if (stickRef.current) {
        smoothScrollingRef.current = behavior === "smooth"
        pendingSmoothScrollRef.current = false
        runIntentionalScroll(() => {
          scrollToEnd({ behavior })
        })
        return
      }
      smoothScrollingRef.current = behavior === "smooth"
      pendingSmoothScrollRef.current = true
      setStickImmediate(true)
    },
    [runIntentionalScroll, setStickImmediate]
  )

  const contextValue = useMemo<StickContextValue>(
    () => ({
      enabled,
      stickRef,
      threshold: scrollEdgeThreshold,
      viewportRef,
      contentRef,
      lastScrollTopRef,
      smoothScrollingRef,
      pendingSmoothScrollRef,
      intentionalScrollRef,
      touchYRef,
      setStickImmediate,
      requestStickToBottom,
      runIntentionalScroll,
    }),
    [enabled, scrollEdgeThreshold, setStickImmediate, requestStickToBottom, runIntentionalScroll]
  )

  return (
    <StickContext.Provider value={contextValue}>
      <StickValueContext.Provider value={stick}>
        <MessageScrollerPrimitive.Provider
          autoScroll={enabled ? stick : false}
          scrollEdgeThreshold={scrollEdgeThreshold}
          {...props}
        >
          {children}
        </MessageScrollerPrimitive.Provider>
      </StickValueContext.Provider>
    </StickContext.Provider>
  )
}

function MessageScroller({
  className,
  ...props
}: React.ComponentProps<typeof MessageScrollerPrimitive.Root>) {
  return (
    <MessageScrollerPrimitive.Root
      data-slot="message-scroller"
      className={cn(
        "group/message-scroller relative flex size-full min-h-0 flex-col overflow-hidden",
        className
      )}
      {...props}
    />
  )
}

function MessageScrollerViewport({
  className,
  ref,
  onKeyDown,
  onScroll,
  onTouchMove,
  onTouchStart,
  onWheel,
  ...props
}: React.ComponentProps<typeof MessageScrollerPrimitive.Viewport>) {
  const ctx = useContext(StickContext)
  const localRef = useRef<HTMLDivElement | null>(null)
  const ignoringSyntheticTouchRef = useRef(false)
  const combinedRef = useMemo(
    () => mergeRefs(localRef, ctx?.viewportRef, ref),
    [ctx?.viewportRef, ref]
  )

  useLayoutEffect(() => {
    const el = localRef.current
    if (!el || !ctx?.enabled) return
    ctx.lastScrollTopRef.current = el.scrollTop
    const nativeScrollTo = typeof el.scrollTo === "function" ? el.scrollTo.bind(el) : null
    const guardedScrollTo: typeof el.scrollTo = ((
      optionsOrX?: ScrollToOptions | number,
      y?: number
    ) => {
      if (!ctx.stickRef.current && !ctx.intentionalScrollRef.current) return
      if (typeof optionsOrX === "number") {
        if (nativeScrollTo) nativeScrollTo(optionsOrX, y ?? 0)
        else el.scrollTop = y ?? 0
        ctx.lastScrollTopRef.current = el.scrollTop
        return
      }
      if (nativeScrollTo) {
        nativeScrollTo(optionsOrX)
      } else if (optionsOrX && typeof optionsOrX.top === "number") {
        el.scrollTop = optionsOrX.top
      }
      if (optionsOrX?.behavior !== "smooth") {
        ctx.lastScrollTopRef.current = el.scrollTop
      }
    }) as typeof el.scrollTo
    el.scrollTo = guardedScrollTo
    return () => {
      if (nativeScrollTo) el.scrollTo = nativeScrollTo
    }
  }, [ctx])

  const cancelStick = useCallback(() => {
    if (!ctx?.enabled) return
    ctx.smoothScrollingRef.current = false
    ctx.pendingSmoothScrollRef.current = false
    ctx.setStickImmediate(false)
  }, [ctx])

  return (
    <MessageScrollerPrimitive.Viewport
      data-slot="message-scroller-viewport"
      ref={combinedRef}
      className={cn(
        "size-full min-h-0 min-w-0 scroll-fade-b scrollbar-thin scrollbar-gutter-stable overflow-y-auto overscroll-contain contain-content data-autoscrolling:scrollbar-thumb-transparent data-autoscrolling:scrollbar-track-transparent data-pending-scroll:invisible",
        className
      )}
      onKeyDown={(event) => {
        if (isUpwardKey(event)) cancelStick()
        onKeyDown?.(event)
      }}
      onScroll={(event) => {
        if (ignoringSyntheticTouchRef.current) return
        const el = event.currentTarget
        if (ctx?.enabled) {
          const currentTop = el.scrollTop
          const prevTop = ctx.lastScrollTopRef.current
          ctx.lastScrollTopRef.current = currentTop
          const distanceFromBottom = el.scrollHeight - currentTop - el.clientHeight
          const atBottom = distanceFromBottom <= ctx.threshold

          if (currentTop < prevTop - SCROLL_EPSILON && !atBottom) {
            const wasStuck = ctx.stickRef.current
            cancelStick()
            if (wasStuck) {
              ignoringSyntheticTouchRef.current = true
              try {
                el.dispatchEvent(new Event("touchmove", { bubbles: true }))
                el.dispatchEvent(new Event("scroll"))
              } finally {
                ignoringSyntheticTouchRef.current = false
              }
            }
          } else if (ctx.smoothScrollingRef.current && atBottom) {
            ctx.smoothScrollingRef.current = false
            ctx.setStickImmediate(true)
          } else if (!ctx.stickRef.current && atBottom && currentTop >= prevTop - SCROLL_EPSILON) {
            ctx.setStickImmediate(true)
          }
        }
        onScroll?.(event)
      }}
      onTouchMove={(event) => {
        if (ignoringSyntheticTouchRef.current) return
        if (ctx?.enabled) {
          const y = event.touches[0]?.clientY
          if (y !== undefined) {
            const prevY = ctx.touchYRef.current
            ctx.touchYRef.current = y
            if (prevY !== null && y > prevY + TOUCH_UPWARD_DELTA) cancelStick()
          }
        }
        onTouchMove?.(event)
      }}
      onTouchStart={(event) => {
        if (ctx?.enabled) {
          ctx.touchYRef.current = event.touches[0]?.clientY ?? null
        }
        onTouchStart?.(event)
      }}
      onWheel={(event) => {
        if (event.deltaY < 0) cancelStick()
        onWheel?.(event)
      }}
      {...props}
    />
  )
}

function MessageScrollerContent({
  className,
  ref,
  ...props
}: React.ComponentProps<typeof MessageScrollerPrimitive.Content>) {
  const ctx = useContext(StickContext)
  const combinedRef = useMemo(() => mergeRefs(ctx?.contentRef, ref), [ctx?.contentRef, ref])

  return (
    <MessageScrollerPrimitive.Content
      data-slot="message-scroller-content"
      ref={combinedRef}
      className={cn("flex h-max min-h-full flex-col gap-6", className)}
      {...props}
    />
  )
}

function MessageScrollerItem({
  className,
  scrollAnchor = false,
  ...props
}: React.ComponentProps<typeof MessageScrollerPrimitive.Item>) {
  return (
    <MessageScrollerPrimitive.Item
      data-slot="message-scroller-item"
      scrollAnchor={scrollAnchor}
      className={cn("min-w-0 shrink-0", className)}
      {...props}
    />
  )
}

function MessageScrollerButton({
  behavior = "smooth",
  direction = "end",
  className,
  children,
  onClick,
  render,
  variant = "secondary",
  size = "icon-sm",
  ...props
}: React.ComponentProps<typeof MessageScrollerPrimitive.Button> &
  Pick<React.ComponentProps<typeof Button>, "variant" | "size">) {
  const ctx = useContext(StickContext)
  const { scrollToEnd, scrollToStart } = useMessageScrollerPrimitive()

  return (
    <MessageScrollerPrimitive.Button
      data-slot="message-scroller-button"
      data-direction={direction}
      data-variant={variant}
      data-size={size}
      behavior={behavior}
      direction={direction}
      className={cn(
        "absolute inset-s-1/2 -translate-x-1/2 border-border bg-background text-foreground transition-[translate,scale,opacity] duration-200 hover:bg-muted hover:text-foreground data-[active=false]:pointer-events-none data-[active=false]:scale-95 data-[active=false]:opacity-0 data-[active=false]:duration-400 data-[active=false]:ease-[cubic-bezier(0.7,0,0.84,0)] data-[active=true]:translate-y-0 data-[active=true]:scale-100 data-[active=true]:opacity-100 data-[active=true]:ease-[cubic-bezier(0.23,1,0.32,1)] data-[direction=end]:bottom-4 data-[direction=end]:data-[active=false]:translate-y-full data-[direction=start]:top-4 data-[direction=start]:data-[active=false]:-translate-y-full rtl:translate-x-1/2 data-[direction=start]:[&_svg]:rotate-180",
        className
      )}
      render={render ?? <Button variant={variant} size={size} />}
      onClick={(event) => {
        onClick?.(event)
        if (event.defaultPrevented || !ctx?.enabled) return
        event.preventDefault()
        event.currentTarget.blur()
        if (direction === "end") {
          ctx.requestStickToBottom(behavior, scrollToEnd)
          return
        }
        ctx.smoothScrollingRef.current = false
        ctx.pendingSmoothScrollRef.current = false
        ctx.setStickImmediate(false)
        ctx.runIntentionalScroll(() => {
          scrollToStart({ behavior })
        })
      }}
      {...props}
    >
      {children ?? (
        <>
          <ArrowDownIcon size={14} />
          <span className="sr-only">
            {direction === "end" ? "Scroll to end" : "Scroll to start"}
          </span>
        </>
      )}
    </MessageScrollerPrimitive.Button>
  )
}

function MessageScrollerAutoEnd() {
  const ctx = useContext(StickContext)
  useContext(StickValueContext)
  const { scrollToEnd } = useMessageScrollerPrimitive()

  const pinToEndIfNeeded = useCallback(() => {
    if (!ctx?.enabled || !ctx.stickRef.current) return
    const viewport = ctx.viewportRef.current
    if (!viewport) return
    const spacer = ctx.contentRef.current?.querySelector<HTMLElement>("[data-message-scroller-spacer]")
    const hasSpacer = spacer !== null && spacer !== undefined && !spacer.hidden
    const distanceFromBottom = viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight
    if (!hasSpacer && distanceFromBottom <= SCROLL_EPSILON) return
    ctx.runIntentionalScroll(() => {
      scrollToEnd({ behavior: "auto" })
    })
  }, [ctx, scrollToEnd])

  useLayoutEffect(() => {
    if (!ctx?.enabled) {
      scrollToEnd({ behavior: "auto" })
      return
    }
    ctx.smoothScrollingRef.current = false
    ctx.pendingSmoothScrollRef.current = false
    ctx.setStickImmediate(true)
    ctx.runIntentionalScroll(() => {
      scrollToEnd({ behavior: "auto" })
    })
  }, [ctx, scrollToEnd])

  useLayoutEffect(() => {
    if (!ctx?.enabled || !ctx.stickRef.current) return
    if (ctx.pendingSmoothScrollRef.current) {
      ctx.pendingSmoothScrollRef.current = false
      ctx.runIntentionalScroll(() => {
        scrollToEnd({ behavior: "smooth" })
      })
      return
    }
    if (ctx.smoothScrollingRef.current) return
    pinToEndIfNeeded()
  })

  useEffect(() => {
    if (!ctx?.enabled) return
    const content = ctx.contentRef.current
    const viewport = ctx.viewportRef.current
    if (!content || !viewport) return

    const syncOnChange = () => {
      if (!ctx.stickRef.current) {
        collapseSpacer(content)
        return
      }
      if (ctx.smoothScrollingRef.current) {
        ctx.runIntentionalScroll(() => {
          scrollToEnd({ behavior: "smooth" })
        })
        return
      }
      pinToEndIfNeeded()
    }

    const mutationObserver =
      typeof MutationObserver === "undefined" ? null : new MutationObserver(syncOnChange)
    mutationObserver?.observe(content, { childList: true, subtree: true, characterData: true })

    const resizeObserver =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(syncOnChange)
    resizeObserver?.observe(content)
    resizeObserver?.observe(viewport)

    return () => {
      mutationObserver?.disconnect()
      resizeObserver?.disconnect()
    }
  }, [ctx, pinToEndIfNeeded, scrollToEnd])

  return null
}

function useMessageScroller() {
  const scroller = useMessageScrollerPrimitive()
  const ctx = useContext(StickContext)

  return useMemo(() => {
    if (!ctx?.enabled) return scroller
    return {
      scrollToEnd: (options?: Parameters<typeof scroller.scrollToEnd>[0]) => {
        const behavior = options?.behavior ?? "auto"
        if (!ctx.stickRef.current) {
          ctx.requestStickToBottom(behavior, scroller.scrollToEnd)
          return true
        }
        ctx.smoothScrollingRef.current = behavior === "smooth"
        let result = false
        ctx.runIntentionalScroll(() => {
          result = scroller.scrollToEnd(options)
        })
        return result
      },
      scrollToMessage: (
        messageId: string,
        options?: Parameters<typeof scroller.scrollToMessage>[1]
      ) => {
        ctx.smoothScrollingRef.current = false
        ctx.pendingSmoothScrollRef.current = false
        ctx.setStickImmediate(false)
        let result = false
        ctx.runIntentionalScroll(() => {
          result = scroller.scrollToMessage(messageId, options)
        })
        return result
      },
      scrollToStart: (options?: Parameters<typeof scroller.scrollToStart>[0]) => {
        ctx.smoothScrollingRef.current = false
        ctx.pendingSmoothScrollRef.current = false
        ctx.setStickImmediate(false)
        let result = false
        ctx.runIntentionalScroll(() => {
          result = scroller.scrollToStart(options)
        })
        return result
      },
    }
  }, [ctx, scroller])
}

export {
  MessageScrollerProvider,
  MessageScroller,
  MessageScrollerAutoEnd,
  MessageScrollerViewport,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerButton,
  useMessageScroller,
  useMessageScrollerScrollable,
  useMessageScrollerVisibility,
}
