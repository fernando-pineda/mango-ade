import { GlobeIcon } from "@/components/animate-ui/icons/globe"
import { HouseIcon } from "@/components/animate-ui/icons/house"
import type { PlaceId } from "@/lib/ipc"

export function PlaceIcon({ place, size }: { place: PlaceId; size: number }) {
  return place === "local" ? <HouseIcon size={size} /> : <GlobeIcon size={size} />
}
