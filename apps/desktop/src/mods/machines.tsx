import type { PlaceSnapshot } from "@/lib/ipc"

import { modsStore } from "./store"
import { Zone } from "./zone"

export function ModsMachines({ places }: { places: readonly PlaceSnapshot[] }) {
  const machines = modsStore.use((state) => state.machines)
  return <Zone fillers={machines} props={{ places }} />
}
