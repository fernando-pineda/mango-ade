import type { PlaceId } from "@/lib/ipc"

import { applyWidgetAction, deleteWidget, refreshWidget, type Widget } from "./ipc"
import { followLink, linkFor } from "./link"
import type { JsonObject } from "./schema"
import { applyAction, rollSpec } from "./template"
import { forgetWidget, refreshWidgets, upsertWidget } from "./store"

const NAVIGATION = new Set(["open_url", "open_bot", "open_app"])

export async function performWidgetAction(place: PlaceId, widget: Widget, action: JsonObject): Promise<void> {
  if (typeof action.type === "string" && NAVIGATION.has(action.type)) {
    const link = linkFor(action, place, widget.createdByBot)
    if (link !== null) await followLink(link, true)
    return
  }
  if (action.type !== "refresh") {
    const spec = rollSpec(widget.spec, Date.now())
    const next = applyAction(spec.state ?? {}, action)
    if (next.changed) upsertWidget(place, { ...widget, spec: { ...spec, state: next.state } }, true)
  }
  try {
    upsertWidget(place, await applyWidgetAction(place, widget.slug, action), true)
  } catch (failure) {
    await refreshWidgets(place)
    throw failure
  }
}

export async function refreshWidgetData(place: PlaceId, slug: string): Promise<void> {
  upsertWidget(place, await refreshWidget(place, slug), true)
}

export async function removeWidget(place: PlaceId, slug: string): Promise<void> {
  await deleteWidget(place, slug)
  forgetWidget(place, slug)
}
