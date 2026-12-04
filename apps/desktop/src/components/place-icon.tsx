import { Icon } from "rift-ds"

import type { PlaceId } from "@/lib/ipc"

export function PlaceIcon({ place }: { place: PlaceId }) {
  return <Icon name={place === "local" ? "home" : "language"} size="500" tone="neutral" />
}
