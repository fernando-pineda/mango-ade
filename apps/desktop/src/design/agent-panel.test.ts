import { describe, expect, it } from "vitest"

import { pickDesignAgent } from "./agent-panel"
import type { ListedBot } from "@/bots/ipc"

function bot(id: number, name: string): ListedBot {
  return { bot: { id, spec: { name } }, replying: false } as unknown as ListedBot
}

describe("design agent choice", () => {
  const bots = [bot(1, "Shield"), bot(2, "Mac"), bot(3, " kora ")]

  it("prefers the agent saved for this project, then the one named like the project, then the first", () => {
    expect(pickDesignAgent(bots, 2, "Kora")?.bot.id).toBe(2)
    expect(pickDesignAgent(bots, undefined, "Kora")?.bot.id).toBe(3)
    expect(pickDesignAgent(bots, 99, "KORA")?.bot.id).toBe(3)
    expect(pickDesignAgent(bots, undefined, "Atlas")?.bot.id).toBe(1)
    expect(pickDesignAgent([], undefined, "Kora")).toBeUndefined()
  })
})
