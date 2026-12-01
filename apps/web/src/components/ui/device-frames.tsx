import { useEffect } from "react"
import { AnimatePresence, motion } from "motion/react"
import type { ScreenshotAsset } from "@/data/homepage"
import { cn } from "@/lib/cn"

interface FrameProps {
  readonly asset: ScreenshotAsset
  readonly priority?: boolean
  readonly onInspect?: (asset: ScreenshotAsset) => void
  readonly className?: string
}

export function DesktopFrame({
  asset,
  priority = false,
  onInspect,
  className,
}: FrameProps) {
  return (
    <div
      className={cn(
        "group relative overflow-hidden rounded-2xl bg-[#0e0e0e] shadow-(--custom-shadow-lifted) ring-1 ring-black/15 dark:ring-white/12",
        className,
      )}
    >
      <img
        src={asset.src}
        alt={asset.alt}
        width={asset.width}
        height={asset.height}
        loading={priority ? "eager" : "lazy"}
        fetchPriority={priority ? "high" : "auto"}
        decoding="async"
        className="block h-auto w-full select-none object-cover"
      />

      {onInspect ? (
        <button
          type="button"
          onClick={() => {
            onInspect(asset)
          }}
          aria-label={"Inspect " + asset.title + " full size"}
          className="absolute inset-0 flex cursor-zoom-in items-end justify-end p-3 opacity-0 transition-opacity duration-200 group-hover:opacity-100 focus-visible:opacity-100"
        >
          <span className="rounded-full bg-black/75 px-3 py-1.5 text-xs font-medium text-white shadow-lg ring-1 ring-white/15 backdrop-blur-md">
            Inspect full size
          </span>
        </button>
      ) : null}
    </div>
  )
}

export function PhoneFrame({
  asset,
  priority = false,
  onInspect,
  className,
  showIsland = true,
}: FrameProps & { readonly showIsland?: boolean }) {
  const aspectRatio = String(asset.width) + " / " + String(asset.height)

  const content = (
    <div
      style={{ aspectRatio }}
      className={cn(
        "relative overflow-hidden rounded-[2rem] border-[4px] border-neutral-800 bg-black shadow-[0_24px_60px_-15px_rgba(0,0,0,0.65)] ring-1 ring-white/15 dark:border-neutral-700/90",
        onInspect ? "cursor-pointer transition-transform duration-200 hover:-translate-y-0.5" : "",
        className,
      )}
    >
      {showIsland ? (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute top-[1.6%] left-1/2 z-10 h-[2.2%] w-[26%] -translate-x-1/2 rounded-full bg-black ring-1 ring-white/10"
        />
      ) : null}

      <img
        src={asset.src}
        alt={asset.alt}
        width={asset.width}
        height={asset.height}
        loading={priority ? "eager" : "lazy"}
        fetchPriority={priority ? "high" : "auto"}
        decoding="async"
        className="block h-full w-full select-none object-cover"
      />

      <span
        aria-hidden="true"
        className="pointer-events-none absolute bottom-[1.1%] left-1/2 z-10 h-[3px] w-[34%] -translate-x-1/2 rounded-full bg-white/30"
      />
    </div>
  )

  if (!onInspect) {
    return content
  }

  return (
    <button
      type="button"
      onClick={() => {
        onInspect(asset)
      }}
      aria-label={"Inspect " + asset.title + " iOS screen"}
      className="block w-full text-left outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-[2rem]"
    >
      {content}
    </button>
  )
}

interface ScreenshotLightboxProps {
  readonly asset: ScreenshotAsset | null
  readonly onClose: () => void
  readonly onPrev?: () => void
  readonly onNext?: () => void
}

export function ScreenshotLightbox({
  asset,
  onClose,
  onPrev,
  onNext,
}: ScreenshotLightboxProps) {
  useEffect(() => {
    if (!asset) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose()
      if (event.key === "ArrowLeft" && onPrev) onPrev()
      if (event.key === "ArrowRight" && onNext) onNext()
    }
    window.addEventListener("keydown", onKeyDown)
    return () => {
      window.removeEventListener("keydown", onKeyDown)
    }
  }, [asset, onClose, onPrev, onNext])

  const isPortrait = asset ? asset.height > asset.width : false

  return (
    <AnimatePresence>
      {asset ? (
        <motion.div
          role="dialog"
          aria-modal="true"
          aria-label={asset.title}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.18 }}
          onClick={onClose}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/82 p-4 backdrop-blur-md sm:p-8"
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.97, y: 8 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.97, y: 8 }}
            transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
            onClick={(event) => {
              event.stopPropagation()
            }}
            className={cn(
              "relative flex max-h-[92vh] flex-col overflow-hidden rounded-2xl bg-[#111111] shadow-2xl ring-1 ring-white/15",
              isPortrait ? "w-auto max-w-[420px]" : "w-full max-w-6xl",
            )}
          >
            <div className="flex items-center justify-between gap-4 border-b border-white/10 px-4 py-3 text-white">
              <div className="min-w-0">
                <p className="truncate text-sm font-medium">{asset.title}</p>
                <p className="truncate font-mono text-xs text-neutral-400">{asset.subtitle}</p>
              </div>
              <div className="flex items-center gap-2">
                {onPrev && onNext ? (
                  <>
                    <button
                      type="button"
                      onClick={onPrev}
                      aria-label="Previous screenshot"
                      className="cursor-pointer rounded-full border border-white/15 px-2.5 py-1 text-xs text-neutral-200 transition-colors hover:bg-white/10"
                    >
                      Prev
                    </button>
                    <button
                      type="button"
                      onClick={onNext}
                      aria-label="Next screenshot"
                      className="cursor-pointer rounded-full border border-white/15 px-2.5 py-1 text-xs text-neutral-200 transition-colors hover:bg-white/10"
                    >
                      Next
                    </button>
                  </>
                ) : null}
                <button
                  type="button"
                  onClick={onClose}
                  aria-label="Close preview"
                  className="cursor-pointer rounded-full bg-white/10 px-3 py-1 text-xs font-medium text-white transition-colors hover:bg-white/20"
                >
                  Esc
                </button>
              </div>
            </div>

            <div className="flex items-center justify-center overflow-auto bg-black p-2 sm:p-4">
              <img
                src={asset.src}
                alt={asset.alt}
                width={asset.width}
                height={asset.height}
                className={cn(
                  "rounded-lg object-contain",
                  isPortrait ? "max-h-[72vh] w-auto" : "max-h-[75vh] w-full",
                )}
              />
            </div>

            <div className="border-t border-white/10 px-4 py-2.5 text-xs text-neutral-300">
              {asset.caption}
            </div>
          </motion.div>
        </motion.div>
      ) : null}
    </AnimatePresence>
  )
}
