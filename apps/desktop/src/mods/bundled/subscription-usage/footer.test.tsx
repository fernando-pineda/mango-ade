import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"

import { renderToStaticMarkup } from "react-dom/server"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

import { modApi } from "../../api"
import { BUNDLED } from ".."
import { ProviderCard, UsageBar, type Reading } from "./footer"
import { loadMods, type ModSource } from "../../loader"
import { derive } from "../../store"

let folder = ""

beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), "mango-footer-"))
})

afterAll(async () => {
  await rm(folder, { recursive: true })
})

const FAKE_MOD = `export default () => ({
  usage: [{ id: "fake", name: "Fake", icon: () => null, read: async () => [{ label: "5h", text: "42%", percent: 42 }] }],
})`

async function fakeMod(): Promise<ModSource> {
  const file = join(folder, "fake.js")
  await writeFile(file, FAKE_MOD)
  return { name: "fake", origin: "user", location: file, load: () => import(/* @vite-ignore */ pathToFileURL(file).href) }
}

describe("usage footer", () => {
  it("renders the usage of a fake provider from a fake mod", async () => {
    const { usage } = derive(await loadMods([...BUNDLED, await fakeMod()], () => modApi({}, () => undefined)))
    expect(usage.map((provider) => provider.name)).toEqual(["Fake"])
    const readings = new Map<string, Reading>()
    for (const provider of usage) readings.set(provider.id, { items: await provider.read(), error: null, at: 0 })
    const html = renderToStaticMarkup(<UsageBar providers={usage} readings={readings} />)
    expect(html).toContain('aria-label="Fake"')
    expect(html).toContain("42%")
  })

  const stubProvider = (id: string, name: string) => ({
    id,
    name,
    icon: () => null,
    read: () => Promise.resolve([]),
  })

  it("renders ProviderCard labels in white, threshold colors on percentages, and Updated time", () => {
    const provider = stubProvider("antigravity", "Antigravity")
    const reading: Reading = {
      at: new Date(2026, 10, 30, 16, 30).getTime(),
      error: null,
      items: [
        { label: "5h", text: "69%", percent: 69, detail: "Gemini, 5-hour" },
        { label: "wk", text: "70%", percent: 70, detail: "Gemini, Weekly" },
        { label: "3P 5h", text: "90%", percent: 90, detail: "Claude & GPT, 5-hour" },
        { label: "bal", text: "$1.20", detail: "Balance" },
      ],
    }
    const html = renderToStaticMarkup(<ProviderCard provider={provider} reading={reading} />)
    expect(html).toContain("grid-cols-[minmax(0,1fr)_auto]")
    expect(html).toContain('<dt class="text-text-primary">Gemini, 5-hour</dt><dd class="text-end whitespace-nowrap tabular-nums text-text-primary">69%</dd>')
    expect(html).toContain('<dt class="text-text-primary">Gemini, Weekly</dt><dd class="text-end whitespace-nowrap tabular-nums text-status-yellow-text">70%</dd>')
    expect(html).toContain('<dt class="text-text-primary">Claude &amp; GPT, 5-hour</dt><dd class="text-end whitespace-nowrap tabular-nums text-text-destructive">90%</dd>')
    expect(html).toContain('<dt class="text-text-primary">Balance</dt><dd class="text-end whitespace-nowrap tabular-nums text-text-primary">$1.20</dd>')
    expect(html).toContain('<dt class="text-text-secondary">Updated</dt>')
  })

  it("hides a provider whose latest read ended in an error, keeps reading and ok ones", () => {
    const ok = stubProvider("fal", "fal")
    const broken = stubProvider("claude", "Claude")
    const pending = stubProvider("daytona", "Daytona")
    const readings = new Map<string, Reading>([
      [ok.id, { items: [{ label: "bal", text: "$12.81" }], error: null, at: 0 }],
      [broken.id, { items: null, error: "claude is not installed", at: 0 }],
    ])
    const html = renderToStaticMarkup(<UsageBar providers={[broken, pending, ok]} readings={readings} />)
    expect(html).toContain('aria-label="fal"')
    expect(html).toContain("$12.81")
    expect(html).toContain('aria-label="Daytona"')
    expect(html).not.toContain('aria-label="Claude"')
    expect(html).not.toContain("text-text-destructive")
  })

  it("renders Reading state when no reading exists yet", () => {
    const provider = stubProvider("claude", "Claude")
    const html = renderToStaticMarkup(<ProviderCard provider={provider} reading={undefined} />)
    expect(html).toContain("Reading…")
    expect(html).not.toContain("<dl")
  })
})
