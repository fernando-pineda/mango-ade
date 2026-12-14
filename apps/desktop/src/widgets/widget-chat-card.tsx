import { RiLayoutGridLine } from "@remixicon/react"
import { useState } from "react"

import { Button } from "@/components/base/buttons/button"
import type { PlaceId } from "@/lib/ipc"

import { followLink } from "./link"
import type { WidgetSize } from "./schema"
import { findWidget, useWidgetsLive, widgetsStore } from "./store"
import { ActionError, HomeScreenHint, LiveWidget, SizeSwitch, usePreviewSize } from "./widget-parts"
import type { Widget } from "./ipc"

function Preview({ place, widget, size: preferred }: { place: PlaceId; widget: Widget; size?: WidgetSize }) {
  const [size, setSize] = usePreviewSize(place, widget, preferred)
  const [error, setError] = useState<string | null>(null)
  return (
    <>
      <div className="flex flex-col items-center gap-3 rounded-2xl border border-separator-border bg-background-tertiary-default p-4" data-widget-stage="">
        <SizeSwitch size={size} widget={widget} onChange={setSize} />
        <LiveWidget place={place} size={size} widget={widget} onError={setError} />
      </div>
      <ActionError error={error} />
      <HomeScreenHint
        action={
          <Button
            iconOnly
            aria-label="Open in Widgets"
            data-widget-open=""
            leadingIcon={RiLayoutGridLine}
            size="small"
            variant="secondary"
            onClick={() => {
              void followLink(`mango://widget/${encodeURIComponent(place)}/${encodeURIComponent(widget.slug)}`)
            }}
          />
        }
        widget={widget}
      />
    </>
  )
}

export function WidgetChatCard({ place, slug, title, size }: { place: PlaceId; slug: string; title: string; size?: WidgetSize }) {
  useWidgetsLive([place])
  const byPlace = widgetsStore.use((current) => current)
  const widget = findWidget(byPlace, { place, slug })
  const loaded = byPlace.get(place)?.loaded === true
  return (
    <section aria-label={title} className="flex w-full max-w-[420px] min-w-0 flex-col gap-2" data-ui="widget" data-widget-card={slug}>
      {widget !== null ? (
        <Preview place={place} size={size} widget={widget} />
      ) : (
        <p className="rounded-2xl border border-separator-border bg-background-tertiary-default px-3 py-4 text-body-2-regular text-text-secondary" data-widget-missing="">
          {loaded ? `The widget ${title} was deleted.` : `Loading ${title}...`}
        </p>
      )}
    </section>
  )
}
