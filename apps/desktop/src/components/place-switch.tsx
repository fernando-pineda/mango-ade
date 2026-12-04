import { SegmentedControl } from "rift-ds"

import type { PlaceId, PlaceSnapshot } from "@/lib/ipc"
import { placeChoices } from "@/lib/place-status"

import "./components.css"

export function PlaceSwitch({
  places,
  value,
  onValueChange,
}: {
  places: readonly PlaceSnapshot[]
  value: PlaceId | undefined
  onValueChange: (place: PlaceId) => void
}) {
  return (
    <SegmentedControl
      aria-label="Machine"
      className="place-switch"
      segments={placeChoices(places)}
      size="compact"
      value={value ?? ""}
      onValueChange={(next) => {
        const picked = places.find((snapshot) => snapshot.place === next)
        if (picked) onValueChange(picked.place)
      }}
    />
  )
}
