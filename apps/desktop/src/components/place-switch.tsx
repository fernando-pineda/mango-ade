import { HaloSegmented } from "@/components/ui/halo-segmented"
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
    <HaloSegmented
      className="shrink-0"
      items={placeChoices(places)}
      value={value ?? ""}
      onValueChange={(next) => {
        const picked = places.find((snapshot) => snapshot.place === next)
        if (picked) onValueChange(picked.place)
      }}
    />
  )
}
