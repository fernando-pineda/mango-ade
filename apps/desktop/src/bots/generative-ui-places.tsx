import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url"
import { useRef } from "react"
import { createPortal } from "react-dom"

import { GenUiPlaces } from "@/components/application/gen-ui/places/gen-ui-places"
import { PlaceDetailPanel, PlaceHeader, type PlacePanelSlot } from "@/components/application/gen-ui/places/place-panel"
import { PlaceRowCard, PlaceTileCard, routeAction, webAction, type PlaceAction } from "@/components/application/gen-ui/places/place-ui"
import type { PlaceId } from "@/lib/ipc"

import { useMediaUrl } from "./attachment-url"
import "./generative-ui-places.css"
import type { UiComponent } from "./ipc"

type PlacesMap = Extract<UiComponent, { kind: "places_map" }>
type Place = PlacesMap["places"][number] & { id: string }

void import("maplibre-gl").then((maplibre) => {
  if (!maplibre.getWorkerUrl()) maplibre.setWorkerUrl(workerUrl)
})

function bounds(places: readonly Place[]): [[number, number], [number, number]] {
  const lats = places.map((place) => place.lat)
  const lngs = places.map((place) => place.lng)
  const pad = Math.max(0.05, (Math.max(...lats) - Math.min(...lats)) * 2, (Math.max(...lngs) - Math.min(...lngs)) * 2)
  return [
    [Math.max(-180, Math.min(...lngs) - pad), Math.max(-85, Math.min(...lats) - pad)],
    [Math.min(180, Math.max(...lngs) + pad), Math.min(85, Math.max(...lats) + pad)],
  ]
}

function actions(place: Place): PlaceAction[] {
  return place.url === undefined ? [routeAction(place, true)] : [routeAction(place, true), webAction(place.url)]
}

function meta(place: Place): string {
  return [place.rating?.toFixed(1), place.category].filter((part) => part !== undefined).join(" - ")
}

function scrollParent(element: HTMLElement | null): HTMLElement | null {
  let outermost: HTMLElement | null = null
  for (let node = element?.parentElement ?? null; node !== null; node = node.parentElement) {
    if (!/(auto|scroll)/.test(getComputedStyle(node).overflowY)) continue
    if (node.scrollHeight > node.clientHeight) return node
    outermost = node
  }
  return outermost
}

function PlaceCard({ owner, place, variant, onOpen }: { owner: { place: PlaceId; bot: number }; place: Place; variant: "row" | "tile" | "marker"; onOpen: (id: string) => void }) {
  const thumb = useMediaUrl(owner.place, owner.bot, place.photo).url ?? ""
  const info = { id: place.id, name: place.name, thumb, meta: meta(place), line: place.address ?? "" }
  if (variant === "row") return <PlaceRowCard actions={actions(place)} info={info} onOpen={onOpen} />
  if (variant === "tile") return <PlaceTileCard actions={actions(place)} info={info} onOpen={onOpen} />
  return <PlaceTileCard info={info} />
}

function PlacePanel({ owner, place, slot }: { owner: { place: PlaceId; bot: number }; place: Place; slot: PlacePanelSlot }) {
  const photo = useMediaUrl(owner.place, owner.bot, place.photo).url
  return (
    <PlaceDetailPanel name={place.name} photos={photo === null ? [] : [{ src: photo, alt: place.name }]} placeId={place.id} {...slot}>
      <PlaceHeader actions={actions(place)} address={place.address ?? ""} description={place.description ?? ""} name={place.name} rating={place.rating} subtitle={place.rating === undefined ? place.category : undefined} />
    </PlaceDetailPanel>
  )
}

export default function GenerativeUiPlaces({ owner, title, places: input }: PlacesMap & { owner: { place: PlaceId; bot: number } }) {
  const stageRef = useRef<HTMLDivElement>(null)
  const viewportRef = useRef<HTMLElement | null>(null)
  const places = input.map((place, index) => ({ ...place, id: String(index) }))
  return (
    <div
      ref={(node) => {
        viewportRef.current = scrollParent(node)
      }}
      className="min-w-0"
      data-ui="places_map"
    >
      {createPortal(<div ref={stageRef} className="pointer-events-none fixed inset-0 z-40 overflow-hidden" data-gen-ui-stage="" />, document.body)}
      <GenUiPlaces
        initialIds={places.map((place) => place.id)}
        label={title ?? "Places on a map"}
        maxBounds={bounds(places)}
        pin={(place) => ({ text: place.rating?.toFixed(1) ?? String(Number(place.id) + 1), label: place.name })}
        places={places}
        renderCard={(place, variant, onOpen) => <PlaceCard onOpen={onOpen} owner={owner} place={place} variant={variant} />}
        renderPanel={(place, slot) => <PlacePanel owner={owner} place={place} slot={slot} />}
        stageRef={stageRef}
        viewportRef={viewportRef}
      />
    </div>
  )
}
