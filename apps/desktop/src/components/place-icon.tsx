import { RiGlobalLine, RiHome4Line } from "@remixicon/react"
import type { PlaceId } from "@/lib/ipc"

export function PlaceIcon({ place, size }: { place: PlaceId; size: number }) {
  return place === "local" ? <RiHome4Line size={size} /> : <RiGlobalLine size={size} />
}
