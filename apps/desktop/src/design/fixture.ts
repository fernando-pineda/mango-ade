import type { DesignComment, Journey, JourneyNode, JourneySummary } from "./types"

const variant = (assetId: string, width = 390, height = 844) => ({ assetId, mime: "image/png", width, height, sha256: assetId })

function node(id: string, x: number, y: number, extra: Partial<JourneyNode> = {}): JourneyNode {
  return { id, kind: "screen", title: id, subtitle: null, x, y, width: 200, height: 487, state: null, screen: id, ...extra }
}

export function sampleJourney(): Journey {
  return {
    id: 7,
    title: "Sign in",
    subtitle: "iOS onboarding",
    platform: "mobile",
    authorBotId: 3,
    authorPlace: null,
    screens: {
      welcome: { title: "Welcome", platform: null, historical: false, versionLabel: null, variants: { light: variant("a1"), dark: variant("a2") } },
      email: { title: "Email", platform: null, historical: false, versionLabel: null, variants: { light: variant("b1"), dark: null } },
      error: { title: "Error", platform: null, historical: false, versionLabel: null, variants: { light: variant("c1"), dark: variant("c2") } },
    },
    graph: {
      width: 1000,
      height: 600,
      nodes: [node("welcome", 56, 56), { id: "method", kind: "decision", title: "Sign-in method?", subtitle: null, x: 360, y: 261, width: 160, height: 76, state: null, screen: null }, node("email", 624, 56)],
      edges: [
        { from: "welcome", to: "method", points: [[256, 299], [360, 299]], label: "Continue", labelAt: [308, 279], tone: "neutral" },
        { from: "method", to: "email", points: [[520, 299], [624, 299]], label: null, labelAt: null, tone: "error" },
      ],
    },
    branches: [
      {
        id: "auth",
        from: "welcome",
        title: "Auth states",
        action: "Auth states",
        hotspot: [10, 80, 80, 10],
        bounds: { x: 56, y: 659, width: 256, height: 579 },
        nodes: [node("error", 84, 723)],
        edges: [{ from: "welcome", to: "error", points: [[156, 595], [184, 723]], label: null, labelAt: null, tone: "neutral" }],
      },
    ],
    createdAtMs: 1,
    updatedAtMs: 2,
  }
}

export function sampleSummary(id: number): JourneySummary {
  return { id, title: `Journey ${String(id)}`, subtitle: null, platform: "mobile", authorBotId: null, authorPlace: null, screenCount: 1, openComments: 0, createdAtMs: 5, updatedAtMs: 5 }
}

export function sampleComment(extra: Partial<DesignComment> = {}): DesignComment {
  return {
    id: 11,
    journeyId: 7,
    number: 1,
    targetNodeIds: ["welcome"],
    pin: { nodeId: "welcome", xPct: 42, yPct: 80, theme: "dark" },
    theme: null,
    author: "owner",
    authorBotId: null,
    body: "Make the button larger",
    status: "open",
    replies: [],
    deliveredAtMs: null,
    createdAtMs: 1,
    updatedAtMs: 1,
    ...extra,
  }
}
