import { SegmentedControl, SegmentedControlItem } from "@/components/base/segmented-control/segmented-control"
import type { PlaceId, PlaceSnapshot } from "@/lib/ipc"
import { placeChoices } from "@/lib/place-status"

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
      aria-label="Place"
      className="shrink-0"
      selectedKeys={value === undefined ? [] : [value]}
      onSelectionChange={(keys) => {
        const picked = places.find((snapshot) => keys.has(snapshot.place))
        if (picked) onValueChange(picked.place)
      }}
    >
      {placeChoices(places).map((choice) => (
        <SegmentedControlItem key={choice.value} id={choice.value} isDisabled={choice.disabled}>
          {choice.label}
        </SegmentedControlItem>
      ))}
    </SegmentedControl>
  )
}
