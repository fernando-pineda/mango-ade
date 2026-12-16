import { useEffect, useId, type CSSProperties, type ReactNode } from "react"
import { AnimatePresence, motion } from "motion/react"
import { assetSrc, type ScreenshotAsset } from "@/data/homepage"
import { useDarkMode } from "@/hooks/use-dark-mode"
import { cn } from "@/lib/cn"

interface FrameProps {
  readonly asset: ScreenshotAsset
  readonly priority?: boolean
  readonly onInspect?: (asset: ScreenshotAsset) => void
  readonly className?: string
}

type Radii = readonly [topLeft: number, topRight: number, bottomRight: number, bottomLeft: number]
type Point = readonly [number, number]

const num = (value: number): string => String(Math.round(value * 1000) / 1000)

function roundedRectPath(x: number, y: number, width: number, height: number, [tl, tr, br, bl]: Radii): string {
  const right = x + width
  const bottom = y + height
  return [
    "M" + num(x + tl) + " " + num(y),
    "H" + num(right - tr),
    "A" + num(tr) + " " + num(tr) + " 0 0 1 " + num(right) + " " + num(y + tr),
    "V" + num(bottom - br),
    "A" + num(br) + " " + num(br) + " 0 0 1 " + num(right - br) + " " + num(bottom),
    "H" + num(x + bl),
    "A" + num(bl) + " " + num(bl) + " 0 0 1 " + num(x) + " " + num(bottom - bl),
    "V" + num(y + tl),
    "A" + num(tl) + " " + num(tl) + " 0 0 1 " + num(x + tl) + " " + num(y),
    "Z",
  ].join(" ")
}

function smoothThrough(points: readonly Point[]): string {
  return points
    .slice(0, -1)
    .map((p1, index) => {
      const p0 = points[index - 1] ?? p1
      const p2 = points[index + 1] ?? p1
      const p3 = points[index + 2] ?? p2
      const c1: Point = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6]
      const c2: Point = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6]
      return "C" + num(c1[0]) + " " + num(c1[1]) + " " + num(c2[0]) + " " + num(c2[1]) + " " + num(p2[0]) + " " + num(p2[1])
    })
    .join(" ")
}

const IPHONE_CORNER_MM: readonly Point[] = [
  [19.43, 0],
  [13.9, 0.04],
  [8.46, 0.92],
  [3.8, 3.8],
  [0.92, 8.46],
  [0.04, 13.9],
  [0, 19.43],
]
const IPHONE_CORNER_RADIUS_MM = 19.43

function profileOutline(x: number, y: number, width: number, height: number, radius: number, fx = 1, fy = 1): string {
  const scale = radius / IPHONE_CORNER_RADIUS_MM
  const at = (px: number, py: number): Point => [(x + px) * fx, (y + py) * fy]
  const topLeft = IPHONE_CORNER_MM.map(([px, py]) => at(px * scale, py * scale)).reverse()
  const topRight = IPHONE_CORNER_MM.map(([px, py]) => at(width - px * scale, py * scale))
  const bottomRight = IPHONE_CORNER_MM.map(([px, py]) => at(width - px * scale, height - py * scale)).reverse()
  const bottomLeft = IPHONE_CORNER_MM.map(([px, py]) => at(px * scale, height - py * scale))
  const edge = (point: Point | undefined): string => (point ? "L" + num(point[0]) + " " + num(point[1]) : "")
  return [
    "M" + num((topLeft.at(-1) ?? [0, 0])[0]) + " " + num((topLeft.at(-1) ?? [0, 0])[1]),
    edge(topRight[0]),
    smoothThrough(topRight),
    edge(bottomRight[0]),
    smoothThrough(bottomRight),
    edge(bottomLeft[0]),
    smoothThrough(bottomLeft),
    edge(topLeft[0]),
    smoothThrough(topLeft),
    "Z",
  ].join(" ")
}

const MAC = {
  width: 1652,
  height: 1066,
  lidX: 50,
  lidWidth: 1552,
  lidHeight: 1028,
  edge: 4,
  bezelSide: 16,
  bezelTop: 16,
  screenWidth: 1512,
  screenHeight: 982,
  lidCorner: 24,
  hingeCorner: 6,
  screenCorner: 12,
  notchWidth: 196,
  notchHeight: 32,
  notchCorner: 10,
  cameraDiameter: 3.5,
  baseHeight: 38,
} as const

const MAC_SCREEN_X = MAC.lidX + MAC.edge + MAC.bezelSide
const MAC_SCREEN_Y = MAC.edge + MAC.bezelTop
const MAC_CENTER_X = MAC.lidX + MAC.lidWidth / 2

const percent = (part: number, whole: number): string => String((part / whole) * 100) + "%"
const macUnit = (points: number): string => "calc(" + String(points) + " * 100cqw / " + String(MAC.width) + ")"

const METAL_TOP: CSSProperties = { stopColor: "var(--frame-metal-top)" }
const METAL_BOTTOM: CSSProperties = { stopColor: "var(--frame-metal-bottom)" }

function InspectOverlay({ asset, label, onInspect, style, children }: { asset: ScreenshotAsset; label: string; onInspect: (asset: ScreenshotAsset) => void; style: CSSProperties; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={() => {
        onInspect(asset)
      }}
      aria-label={label}
      style={style}
      className="absolute z-20 flex cursor-zoom-in items-end justify-end p-3 opacity-0 transition-opacity duration-200 group-hover:opacity-100 focus-visible:opacity-100"
    >
      {children}
    </button>
  )
}

export function DesktopFrame({ asset, priority = false, onInspect, className }: FrameProps) {
  const dark = useDarkMode()
  const ids = useId()
  const lidGradient = "mac-lid-" + ids
  const baseGradient = "mac-base-" + ids
  const glareGradient = "mac-glare-" + ids
  const screenStyle: CSSProperties = {
    left: percent(MAC_SCREEN_X, MAC.width),
    top: percent(MAC_SCREEN_Y, MAC.height),
    width: percent(MAC.screenWidth, MAC.width),
    height: percent(MAC.screenHeight, MAC.height),
  }
  const screenCorners = macUnit(MAC.screenCorner) + " " + macUnit(MAC.screenCorner) + " 0 0"
  const notchLeft = MAC_CENTER_X - MAC.notchWidth / 2
  const notchRight = MAC_CENTER_X + MAC.notchWidth / 2
  const notchBottom = MAC_SCREEN_Y + MAC.notchHeight
  const notchPath =
    "M" + String(notchLeft) + " " + String(MAC_SCREEN_Y) +
    " H" + String(notchRight) +
    " V" + String(notchBottom - MAC.notchCorner) +
    " A" + String(MAC.notchCorner) + " " + String(MAC.notchCorner) + " 0 0 1 " + String(notchRight - MAC.notchCorner) + " " + String(notchBottom) +
    " H" + String(notchLeft + MAC.notchCorner) +
    " A" + String(MAC.notchCorner) + " " + String(MAC.notchCorner) + " 0 0 1 " + String(notchLeft) + " " + String(notchBottom - MAC.notchCorner) +
    " Z"
  const thumb = "M" + String(MAC_CENTER_X - 96) + " " + String(MAC.lidHeight) + " Q" + String(MAC_CENTER_X) + " " + String(MAC.lidHeight + 15) + " " + String(MAC_CENTER_X + 96) + " " + String(MAC.lidHeight) + " Z"

  return (
    <div
      className={cn("group relative w-full drop-shadow-[0_28px_32px_rgb(0_0_0/0.28)]", className)}
      style={{ aspectRatio: String(MAC.width) + " / " + String(MAC.height), containerType: "inline-size" }}
    >
      <svg aria-hidden="true" viewBox={"0 0 " + String(MAC.width) + " " + String(MAC.height)} className="pointer-events-none absolute inset-0 size-full">
        <defs>
          <linearGradient id={lidGradient} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" style={METAL_TOP} />
            <stop offset="1" style={METAL_BOTTOM} />
          </linearGradient>
          <linearGradient id={baseGradient} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" style={METAL_TOP} />
            <stop offset="0.55" style={METAL_BOTTOM} />
            <stop offset="1" style={{ stopColor: "var(--frame-metal-shade)" }} />
          </linearGradient>
        </defs>
        <path d={roundedRectPath(0, MAC.lidHeight, MAC.width, MAC.baseHeight, [3, 3, 26, 26])} fill={"url(#" + baseGradient + ")"} />
        <path d={roundedRectPath(MAC.lidX, 0, MAC.lidWidth, MAC.lidHeight, [MAC.lidCorner, MAC.lidCorner, MAC.hingeCorner, MAC.hingeCorner])} fill={"url(#" + lidGradient + ")"} stroke="var(--frame-rim)" strokeWidth="1.5" />
        <path d={roundedRectPath(MAC.lidX + MAC.edge, MAC.edge, MAC.lidWidth - MAC.edge * 2, MAC.lidHeight - MAC.edge * 2, [MAC.lidCorner - MAC.edge, MAC.lidCorner - MAC.edge, 3, 3])} fill="var(--frame-glass)" />
        <path d={thumb} fill="var(--frame-metal-shade)" opacity="0.7" />
        <rect x="0" y={MAC.lidHeight} width={MAC.width} height="1.5" fill="var(--frame-rim)" opacity="0.55" />
      </svg>

      <div data-device-screen="macbook-pro-14" className="absolute overflow-hidden bg-black" style={{ ...screenStyle, borderRadius: screenCorners }}>
        <img
          src={assetSrc(asset, dark)}
          alt={asset.alt}
          width={asset.width}
          height={asset.height}
          loading={priority ? "eager" : "lazy"}
          fetchPriority={priority ? "high" : "auto"}
          decoding="async"
          draggable={false}
          className="block size-full select-none object-cover"
        />
      </div>

      <svg aria-hidden="true" viewBox={"0 0 " + String(MAC.width) + " " + String(MAC.height)} className="pointer-events-none absolute inset-0 z-10 size-full">
        <defs>
          <linearGradient id={glareGradient} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#fff" stopOpacity="0.06" />
            <stop offset="0.35" stopColor="#fff" stopOpacity="0" />
          </linearGradient>
        </defs>
        <path d={roundedRectPath(MAC_SCREEN_X, MAC_SCREEN_Y, MAC.screenWidth, MAC.screenHeight, [MAC.screenCorner, MAC.screenCorner, 0, 0])} fill={"url(#" + glareGradient + ")"} />
        <path data-device-cutout="notch" d={notchPath} fill="#000" />
        <circle cx={MAC_CENTER_X} cy={MAC_SCREEN_Y + MAC.notchHeight / 2} r={MAC.cameraDiameter / 2} fill="#0b0d12" stroke="#7a86a8" strokeOpacity="0.28" strokeWidth="0.8" />
        <circle cx={MAC_CENTER_X} cy={MAC_SCREEN_Y + MAC.notchHeight / 2} r="0.6" fill="#4a5a8c" opacity="0.6" />
      </svg>

      {onInspect ? (
        <InspectOverlay asset={asset} label={"Inspect " + asset.title + " full size"} onInspect={onInspect} style={{ ...screenStyle, borderRadius: screenCorners }}>
          <span className="rounded-full bg-black/75 px-3 py-1.5 text-xs font-medium text-white shadow-lg ring-1 ring-white/15 backdrop-blur-md">Inspect full size</span>
        </InspectOverlay>
      ) : null}
    </div>
  )
}

const PHONE = {
  caseWidth: 71.85,
  caseHeight: 150.01,
  displayWidth: 66.57,
  displayHeight: 144.73,
  protrusion: 0.45,
  glassInset: 0.8,
  islandWidth: 15.66,
  islandHeight: 6.07,
  islandCenterX: 35.925,
  islandCenterY: 7.99,
  leftButtons: [
    { center: 34.28, length: 6.9 },
    { center: 48.43, length: 11.2 },
    { center: 62.63, length: 11.2 },
  ],
  rightButtons: [{ center: 55.53, length: 17.7 }],
} as const

const PHONE_VIEW_WIDTH = PHONE.caseWidth + PHONE.protrusion * 2
const PHONE_INSET_X = (PHONE.caseWidth - PHONE.displayWidth) / 2
const PHONE_INSET_Y = (PHONE.caseHeight - PHONE.displayHeight) / 2
const PHONE_OUTER_RADIUS = IPHONE_CORNER_RADIUS_MM
const PHONE_DISPLAY_RADIUS = IPHONE_CORNER_RADIUS_MM - PHONE_INSET_X
const PHONE_GLASS_RADIUS = IPHONE_CORNER_RADIUS_MM - PHONE.glassInset

export function PhoneFrame({ asset, priority = false, onInspect, className }: FrameProps) {
  const dark = useDarkMode()
  const ids = useId()
  const bodyGradient = "phone-body-" + ids
  const clipId = "phone-clip-" + ids
  const screenStyle: CSSProperties = {
    left: percent(PHONE.protrusion + PHONE_INSET_X, PHONE_VIEW_WIDTH),
    top: percent(PHONE_INSET_Y, PHONE.caseHeight),
    width: percent(PHONE.displayWidth, PHONE_VIEW_WIDTH),
    height: percent(PHONE.displayHeight, PHONE.caseHeight),
    borderRadius: percent(PHONE_DISPLAY_RADIUS, PHONE.displayWidth) + " / " + percent(PHONE_DISPLAY_RADIUS, PHONE.displayHeight),
    clipPath: "url(#" + clipId + ")",
  }
  const islandX = PHONE.protrusion + PHONE.islandCenterX - PHONE.islandWidth / 2
  const islandY = PHONE.islandCenterY - PHONE.islandHeight / 2
  const sideButton = (side: "left" | "right", center: number, length: number) => {
    const x = side === "left" ? 0 : PHONE.protrusion + PHONE.caseWidth - 0.35
    return <rect key={side + String(center)} x={x} y={center - length / 2} width={PHONE.protrusion + 0.35} height={length} rx="0.22" fill={"url(#" + bodyGradient + ")"} />
  }

  const content = (
    <div
      className={cn("relative w-full drop-shadow-[0_20px_26px_rgb(0_0_0/0.34)]", onInspect ? "transition-transform duration-200 group-hover:-translate-y-0.5" : "", className)}
      style={{ aspectRatio: num(PHONE_VIEW_WIDTH) + " / " + num(PHONE.caseHeight) }}
    >
      <svg aria-hidden="true" viewBox={"0 0 " + num(PHONE_VIEW_WIDTH) + " " + num(PHONE.caseHeight)} className="pointer-events-none absolute inset-0 size-full">
        <defs>
          <linearGradient id={bodyGradient} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" style={METAL_TOP} />
            <stop offset="1" style={METAL_BOTTOM} />
          </linearGradient>
        </defs>
        {PHONE.leftButtons.map((button) => sideButton("left", button.center, button.length))}
        {PHONE.rightButtons.map((button) => sideButton("right", button.center, button.length))}
        <path d={profileOutline(PHONE.protrusion, 0, PHONE.caseWidth, PHONE.caseHeight, PHONE_OUTER_RADIUS)} fill={"url(#" + bodyGradient + ")"} stroke="var(--frame-rim)" strokeWidth="0.18" />
        <path d={profileOutline(PHONE.protrusion + PHONE.glassInset, PHONE.glassInset, PHONE.caseWidth - PHONE.glassInset * 2, PHONE.caseHeight - PHONE.glassInset * 2, PHONE_GLASS_RADIUS)} fill="var(--frame-glass)" />
      </svg>
      <svg aria-hidden="true" width="0" height="0" className="absolute">
        <defs>
          <clipPath id={clipId} clipPathUnits="objectBoundingBox">
            <path d={profileOutline(0, 0, PHONE.displayWidth, PHONE.displayHeight, PHONE_DISPLAY_RADIUS, 1 / PHONE.displayWidth, 1 / PHONE.displayHeight)} />
          </clipPath>
        </defs>
      </svg>
      <div data-device-screen="iphone-18-pro" className="absolute overflow-hidden bg-black" style={screenStyle}>
        <img
          src={assetSrc(asset, dark)}
          alt={asset.alt}
          width={asset.width}
          height={asset.height}
          loading={priority ? "eager" : "lazy"}
          fetchPriority={priority ? "high" : "auto"}
          decoding="async"
          draggable={false}
          className="block size-full select-none object-cover"
        />
      </div>
      <svg aria-hidden="true" viewBox={"0 0 " + num(PHONE_VIEW_WIDTH) + " " + num(PHONE.caseHeight)} className="pointer-events-none absolute inset-0 z-10 size-full">
        <rect data-device-cutout="island" x={islandX} y={islandY} width={PHONE.islandWidth} height={PHONE.islandHeight} rx={PHONE.islandHeight / 2} fill="#000" />
        <circle cx={islandX + PHONE.islandWidth - 2.1} cy={PHONE.islandCenterY} r="0.9" fill="#0b0d12" stroke="#7a86a8" strokeOpacity="0.25" strokeWidth="0.12" />
      </svg>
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
      className="group block w-full cursor-pointer rounded-[26%/13%] text-left outline-none focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring"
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

  const dark = useDarkMode()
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
                src={assetSrc(asset, dark)}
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
