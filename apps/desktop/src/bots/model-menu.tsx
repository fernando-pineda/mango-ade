import { useEffect } from "react"

import { ModelMenu } from "@/components/application/ai-chat/ai-chat-menus"
import type { PlaceId } from "@/lib/ipc"

import { chooseEffort, chooseModel, loadSessionOptions, sessionOptionsStore } from "./session-options"
import { botKey } from "./store"

export function BotModelMenu({ place, bot, provider, busy }: { place: PlaceId; bot: number; provider: string; busy: boolean }) {
  const options = sessionOptionsStore.use((current) => current[botKey(place, bot)])
  useEffect(() => {
    if (!busy) void loadSessionOptions(place, bot)
  }, [place, bot, provider, busy])
  if (options === undefined || (options.models.length === 0 && options.efforts.length === 0)) return null
  return (
    <ModelMenu
      effort={options.effort}
      efforts={options.efforts}
      model={options.model}
      models={options.models}
      onEffortChange={(effort) => void chooseEffort(place, bot, effort)}
      onModelChange={(model) => void chooseModel(place, bot, model)}
    />
  )
}
