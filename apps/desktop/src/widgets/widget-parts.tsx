import { RiDeleteBinLine, RiSmartphoneLine } from "@remixicon/react"
import { useLayoutEffect, useRef, useState, type ReactNode } from "react"

import { Button } from "@/components/base/buttons/button"
import { Modal, ModalBody, ModalFooter, ModalHeader, useModalClose } from "@/components/base/modal/modal"
import { SegmentedControl, SegmentedControlItem } from "@/components/base/segmented-control/segmented-control"
import type { PlaceId } from "@/lib/ipc"
import { IS_ANDROID } from "@/lib/platform"
import { createStore } from "@/lib/store"

import { performWidgetAction, removeWidget } from "./actions"
import type { Widget } from "./ipc"
import { SIZE_LABELS, supportedSizes, textField, WIDGET_DIMENSIONS, type JsonObject, type WidgetSize } from "./schema"
import { previewSizeStore, widgetKey } from "./store"
import { SymbolIcon, WidgetRenderer } from "./widget-renderer"

export const HOME_SCREEN_HINT = 'Add "Widgets" from Mango to your Home Screen, then choose this widget.'
export const ANDROID_WIDGET_HINT = "Open it any time from Apps > Widgets in Mango."

export const widgetDeleteStore = createStore<{ place: PlaceId; widget: Widget } | null>(null)

export function widgetTitle(widget: Widget): string {
  return textField(widget.spec, "title") || widget.slug
}

export function WidgetIcon({ widget, size = 18 }: { widget: Widget; size?: number }) {
  return (
    <span className="flex size-8 shrink-0 items-center justify-center rounded-xl bg-background-tertiary-default text-foreground-icon-primary" data-widget-icon="">
      <SymbolIcon name={textField(widget.spec, "icon")} size={size} />
    </span>
  )
}

export function usePreviewSize(place: PlaceId, widget: Widget, preferred?: WidgetSize): [WidgetSize, (size: WidgetSize) => void] {
  const sizes = supportedSizes(widget.spec)
  const key = widgetKey(place, widget.slug)
  const picked = previewSizeStore.use((current) => current.get(key))
  const fallback = preferred !== undefined && sizes.includes(preferred) ? preferred : (sizes.includes("medium") ? "medium" : (sizes[0] ?? "medium"))
  const size = picked !== undefined && sizes.includes(picked) ? picked : fallback
  return [
    size,
    (next) => {
      previewSizeStore.set(new Map(previewSizeStore.get()).set(key, next))
    },
  ]
}

export function SizeSwitch({ widget, size, onChange }: { widget: Widget; size: WidgetSize; onChange: (size: WidgetSize) => void }) {
  const sizes = supportedSizes(widget.spec)
  if (sizes.length < 2) return null
  return (
    <SegmentedControl
      aria-label="Widget size"
      data-widget-sizes=""
      selectedKeys={[size]}
      onSelectionChange={(keys) => {
        const next = sizes.find((candidate) => keys.has(candidate))
        if (next !== undefined) onChange(next)
      }}
    >
      {sizes.map((candidate) => (
        <SegmentedControlItem key={candidate} id={candidate}>
          {SIZE_LABELS[candidate]}
        </SegmentedControlItem>
      ))}
    </SegmentedControl>
  )
}

export function FitWidget({ size, children }: { size: WidgetSize; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null)
  const [available, setAvailable] = useState<number | null>(null)
  const { width, height } = WIDGET_DIMENSIONS[size]
  useLayoutEffect(() => {
    const element = box.current
    if (element === null || typeof ResizeObserver === "undefined") return
    const observer = new ResizeObserver((entries) => {
      setAvailable(entries[0]?.contentRect.width ?? null)
    })
    observer.observe(element)
    return () => {
      observer.disconnect()
    }
  }, [])
  const scale = available === null ? 1 : Math.min(1, available / width)
  return (
    <div ref={box} className="flex w-full min-w-0 justify-center" data-widget-fit="" style={{ height: height * scale }}>
      <div style={{ width, height, transform: scale === 1 ? undefined : `scale(${String(scale)})`, transformOrigin: "top center" }}>{children}</div>
    </div>
  )
}

export function LiveWidget({ place, widget, size, onError }: { place: PlaceId; widget: Widget; size: WidgetSize; onError: (error: string | null) => void }) {
  return (
    <FitWidget size={size}>
      <WidgetRenderer
        size={size}
        spec={widget.spec}
        onAction={(action: JsonObject) => {
          onError(null)
          performWidgetAction(place, widget, action).catch((failure: unknown) => {
            onError(String(failure))
          })
        }}
      />
    </FitWidget>
  )
}

export function HomeScreenHint({ widget, action }: { widget: Widget; action?: ReactNode }) {
  return (
    <div className="flex min-w-0 items-center gap-3 rounded-2xl bg-background-tertiary-default px-3 py-2.5" data-widget-hint="">
      <WidgetIcon widget={widget} />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-body-2-medium text-text-primary">{widgetTitle(widget)}</span>
        <span className="text-caption-1-regular text-text-secondary">{IS_ANDROID ? ANDROID_WIDGET_HINT : HOME_SCREEN_HINT}</span>
      </span>
      {action}
    </div>
  )
}

export function SetupSteps({ android = IS_ANDROID }: { android?: boolean }) {
  if (android) {
    return (
      <div className="flex items-start gap-3 rounded-2xl border border-separator-border bg-background-primary-default p-3" data-widget-setup="android">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-xl bg-background-tertiary-default text-foreground-icon-primary">
          <RiSmartphoneLine aria-hidden size={18} />
        </span>
        <p className="min-w-0 text-body-2-regular text-text-secondary">
          Home Screen widgets are available on iPhone and iPad. On Android, your widgets stay live here in Mango.
        </p>
      </div>
    )
  }
  return (
    <div className="flex items-start gap-3 rounded-2xl border border-separator-border bg-background-primary-default p-3" data-widget-setup="">
      <span className="flex size-8 shrink-0 items-center justify-center rounded-xl bg-background-tertiary-default text-foreground-icon-primary">
        <RiSmartphoneLine aria-hidden size={18} />
      </span>
      <ol className="flex min-w-0 list-decimal flex-col gap-0.5 ps-4 text-body-2-regular text-text-secondary">
        <li>On your iPhone or iPad, touch and hold the Home Screen, then tap Edit and Add Widget.</li>
        <li>Choose Mango, pick Widgets in the size you want and add it.</li>
        <li>Touch and hold the new widget, tap Edit Widget and choose one of these.</li>
      </ol>
    </div>
  )
}

export function WidgetSource({ widget }: { widget: Widget }) {
  const source = widget.spec.source
  const kind = typeof source === "object" && source !== null && !Array.isArray(source) && typeof source.type === "string" ? source.type : "manual"
  const label = kind === "app_backend" ? "Mango App backend" : kind === "http" ? "HTTP" : "Updated by agents"
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-caption-1-regular" data-widget-meta="">
      <dt className="text-text-tertiary">Data</dt>
      <dd className="text-text-secondary">{label}</dd>
      <dt className="text-text-tertiary">Revision</dt>
      <dd className="text-text-secondary tabular-nums">{widget.revision}</dd>
      {widget.lastRefreshMs === null ? null : (
        <>
          <dt className="text-text-tertiary">Refreshed</dt>
          <dd className="text-text-secondary">{new Date(widget.lastRefreshMs).toLocaleString()}</dd>
        </>
      )}
      {widget.lastError === null ? null : (
        <>
          <dt className="text-text-tertiary">Last error</dt>
          <dd className="break-words text-text-destructive">{widget.lastError}</dd>
        </>
      )}
    </dl>
  )
}

export function WidgetSourceCode({ widget }: { widget: Widget }) {
  return (
    <pre className="max-h-96 min-w-0 overflow-auto rounded-xl bg-background-tertiary-default p-3 font-mono text-caption-1-regular text-text-secondary" data-widget-json="">
      {JSON.stringify(widget.spec, null, 2)}
    </pre>
  )
}

export function ActionError({ error }: { error: string | null }) {
  if (error === null) return null
  return (
    <p className="text-caption-1-regular break-words text-text-destructive" role="alert">
      {error}
    </p>
  )
}

function DeleteFooter({ place, widget }: { place: PlaceId; widget: Widget }) {
  const close = useModalClose()
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  return (
    <>
      <ActionError error={error} />
      <ModalFooter>
        <Button variant="secondary" onClick={close}>
          Cancel
        </Button>
        <Button
          data-widget-confirm-delete=""
          disabled={busy}
          leadingIcon={RiDeleteBinLine}
          variant="danger"
          onClick={() => {
            setBusy(true)
            removeWidget(place, widget.slug)
              .then(close)
              .catch((failure: unknown) => {
                setBusy(false)
                setError(String(failure))
              })
          }}
        >
          Delete widget
        </Button>
      </ModalFooter>
    </>
  )
}

export function WidgetDeleteDialog() {
  const target = widgetDeleteStore.use((current) => current)
  return (
    <Modal
      isOpen={target !== null}
      role="alertdialog"
      size="sm"
      onOpenChange={(open) => {
        if (!open) widgetDeleteStore.set(null)
      }}
    >
      <ModalHeader title={target === null ? "" : `Delete ${widgetTitle(target.widget)}?`} />
      {target === null ? null : (
        <>
          <ModalBody>
            <p className="text-body-regular text-text-secondary">Home Screen copies of this widget show an empty placeholder until you pick another one.</p>
          </ModalBody>
          <DeleteFooter place={target.place} widget={target.widget} />
        </>
      )}
    </Modal>
  )
}
