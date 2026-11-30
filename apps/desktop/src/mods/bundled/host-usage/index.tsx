import type { PlaceSnapshot } from "@/lib/ipc"

import type { Contributions, ModApi } from "../../api"

import { Machines } from "./machines"

export default function hostUsageMod(mango: ModApi): Contributions {
  function HostMachines({ places }: { places: readonly PlaceSnapshot[] }) {
    return <Machines mango={mango} places={places} />
  }
  return { machines: HostMachines }
}
