import type { ModSource } from "../loader"

import * as hostUsage from "./host-usage"
import * as programIcons from "./program-icons"
import * as subscriptionUsage from "./subscription-usage"

function bundled(name: string, module: object): ModSource {
  return { name, origin: "bundled", location: "built in", load: () => Promise.resolve(module) }
}

export const BUNDLED: readonly ModSource[] = [
  bundled("host-usage", hostUsage),
  bundled("subscription-usage", subscriptionUsage),
  bundled("program-icons", programIcons),
]
