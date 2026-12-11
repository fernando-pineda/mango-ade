import { newNodeId } from "./ids"
import type { AutoLayout, DesignNode, NodeKind, Style, TextProps } from "./types"

type Spec = {
  kind: NodeKind
  name: string
  width: number
  height: number
  x?: number
  y?: number
  style?: Partial<Style>
  layout?: Partial<AutoLayout>
  text?: Partial<TextProps> & { content: string }
  children?: Spec[]
}

export type Starter = { id: string; name: string; category: string; build: () => DesignNode[] }

const LAYOUT: AutoLayout = { direction: "column", gap: 0, padding: [0, 0, 0, 0], align: "start", justify: "start", wrap: false }

export function buildSpec(spec: Spec, parent: string | null = null): DesignNode[] {
  const id = newNodeId()
  const node: DesignNode = {
    id,
    parent,
    name: spec.name,
    kind: spec.kind,
    x: spec.x ?? 0,
    y: spec.y ?? 0,
    width: spec.width,
    height: spec.height,
    visible: true,
    locked: false,
    style: { fill: null, stroke: null, radius: 0, opacity: 1, ...spec.style },
    frame: spec.kind === "frame" ? { breakpoint: "custom", clip: true } : null,
    layout: spec.layout === undefined ? null : { ...LAYOUT, ...spec.layout },
    text: spec.text === undefined ? null : { fontSize: 16, fontWeight: 400, lineHeight: 1.4, align: "left", ...spec.text },
    code: null,
    component: null,
    asset: null,
  }
  return [node, ...(spec.children ?? []).flatMap((child) => buildSpec(child, id))]
}

function text(content: string, width: number, size = 15, weight = 400, fill = "var(--color-text-secondary)", align: TextProps["align"] = "left"): Spec {
  return { kind: "text", name: content.slice(0, 32), width, height: Math.ceil(size * 1.4), style: { fill }, text: { content, fontSize: size, fontWeight: weight, align } }
}

function button(label: string, primary = true, width = 132): Spec {
  return {
    kind: "group",
    name: `${label} button`,
    width,
    height: 40,
    style: primary ? { fill: "var(--color-accent-500)", radius: 10 } : { fill: "var(--color-background-primary-default)", radius: 10, stroke: { color: "var(--color-border-button-default)", width: 1 } },
    layout: { direction: "row", align: "center", justify: "center", padding: [8, 14, 8, 14] },
    children: [text(label, width - 28, 15, 500, primary ? "#ffffff" : "var(--color-text-primary)", "center")],
  }
}

function input(label: string, placeholder: string, width = 320): Spec {
  return {
    kind: "group",
    name: `${label} field`,
    width,
    height: 70,
    layout: { direction: "column", gap: 6 },
    children: [
      text(label, width, 14, 500, "var(--color-text-primary)"),
      {
        kind: "group",
        name: "Input",
        width,
        height: 42,
        style: { fill: "var(--color-background-primary-default)", radius: 10, stroke: { color: "var(--color-border-button-default)", width: 1 } },
        layout: { direction: "row", align: "center", padding: [0, 12, 0, 12] },
        children: [text(placeholder, width - 24, 15, 400, "var(--color-text-placeholder)")],
      },
    ],
  }
}

const CARD: Partial<Style> = { fill: "var(--color-background-secondary-default)", radius: 20, stroke: { color: "var(--color-separator-border)", width: 1 } }

export const STARTERS: readonly Starter[] = [
  { id: "button", name: "Button", category: "Primitives", build: () => buildSpec(button("Get started")) },
  { id: "button-secondary", name: "Secondary button", category: "Primitives", build: () => buildSpec(button("Learn more", false)) },
  { id: "input", name: "Input field", category: "Primitives", build: () => buildSpec(input("Email", "you@example.com")) },
  {
    id: "badge",
    name: "Badge",
    category: "Primitives",
    build: () =>
      buildSpec({
        kind: "group",
        name: "Badge",
        width: 72,
        height: 24,
        style: { fill: "var(--color-background-tertiary-default)", radius: 12 },
        layout: { direction: "row", align: "center", justify: "center", padding: [2, 10, 2, 10] },
        children: [text("New", 52, 12, 600, "var(--color-text-primary)", "center")],
      }),
  },
  {
    id: "avatars",
    name: "Avatar group",
    category: "Primitives",
    build: () =>
      buildSpec({
        kind: "group",
        name: "Avatar group",
        width: 136,
        height: 40,
        layout: { direction: "row", gap: 8 },
        children: ["var(--color-accent-300)", "var(--color-blue-300)", "var(--color-emerald-300)"].map((fill, at) => ({
          kind: "ellipse" as const,
          name: `Avatar ${String(at + 1)}`,
          width: 40,
          height: 40,
          style: { fill, stroke: { color: "var(--color-background-primary-default)", width: 2 } },
        })),
      }),
  },
  {
    id: "card",
    name: "Card",
    category: "Cards",
    build: () =>
      buildSpec({
        kind: "frame",
        name: "Card",
        width: 340,
        height: 210,
        style: CARD,
        layout: { direction: "column", gap: 10, padding: [24, 24, 24, 24] },
        children: [text("Project update", 292, 18, 600, "var(--color-text-primary)"), text("Ship the onboarding flow and review the new pricing copy before Friday.", 292, 15), button("Open", true, 96)],
      }),
  },
  {
    id: "stat",
    name: "Stat card",
    category: "Cards",
    build: () =>
      buildSpec({
        kind: "frame",
        name: "Stat card",
        width: 240,
        height: 128,
        style: CARD,
        layout: { direction: "column", gap: 6, padding: [20, 20, 20, 20] },
        children: [text("Monthly revenue", 200, 14), text("$48,210", 200, 30, 700, "var(--color-text-primary)"), text("+12.4% vs last month", 200, 13, 500, "var(--color-emerald-500)")],
      }),
  },
  {
    id: "pricing",
    name: "Pricing card",
    category: "Cards",
    build: () =>
      buildSpec({
        kind: "frame",
        name: "Pricing card",
        width: 320,
        height: 400,
        style: CARD,
        layout: { direction: "column", gap: 12, padding: [28, 28, 28, 28] },
        children: [
          text("Pro", 264, 16, 600, "var(--color-accent-500)"),
          text("$24 / month", 264, 34, 700, "var(--color-text-primary)"),
          text("Everything in Free, plus unlimited projects, version history and agent access.", 264, 15),
          text("✓ Unlimited pages", 264, 15, 500, "var(--color-text-primary)"),
          text("✓ Shared library", 264, 15, 500, "var(--color-text-primary)"),
          text("✓ Priority support", 264, 15, 500, "var(--color-text-primary)"),
          button("Choose Pro", true, 264),
        ],
      }),
  },
  {
    id: "signin",
    name: "Sign-in form",
    category: "Sections",
    build: () =>
      buildSpec({
        kind: "frame",
        name: "Sign-in form",
        width: 380,
        height: 360,
        style: CARD,
        layout: { direction: "column", gap: 16, padding: [32, 30, 32, 30] },
        children: [text("Welcome back", 320, 24, 700, "var(--color-text-primary)"), input("Email", "you@example.com"), input("Password", "••••••••"), button("Sign in", true, 320)],
      }),
  },
  {
    id: "navbar",
    name: "Navbar",
    category: "Sections",
    build: () =>
      buildSpec({
        kind: "frame",
        name: "Navbar",
        width: 1200,
        height: 64,
        style: { fill: "var(--color-background-primary-default)", stroke: { color: "var(--color-separator-border)", width: 1 } },
        layout: { direction: "row", align: "center", justify: "space_between", padding: [0, 32, 0, 32] },
        children: [
          text("Acme", 120, 20, 700, "var(--color-text-primary)"),
          { kind: "group", name: "Links", width: 360, height: 24, layout: { direction: "row", gap: 28 }, children: ["Product", "Pricing", "Docs", "Blog"].map((label) => text(label, 70, 15, 500)) },
          button("Sign up", true, 110),
        ],
      }),
  },
  {
    id: "hero",
    name: "Hero section",
    category: "Sections",
    build: () =>
      buildSpec({
        kind: "frame",
        name: "Hero",
        width: 1200,
        height: 480,
        style: { fill: "var(--color-background-primary-default)" },
        layout: { direction: "column", gap: 20, align: "center", justify: "center", padding: [64, 64, 64, 64] },
        children: [
          text("Design at the speed of thought", 900, 56, 700, "var(--color-text-primary)", "center"),
          text("Lay out pages, reuse components and let your agents build the rest.", 720, 20, 400, "var(--color-text-secondary)", "center"),
          { kind: "group", name: "Actions", width: 284, height: 40, layout: { direction: "row", gap: 12 }, children: [button("Get started"), button("Learn more", false)] },
        ],
      }),
  },
]
