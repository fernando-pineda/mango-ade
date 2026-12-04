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

  it("renders ProviderCard labels in the primary tone, threshold tones on percentages, and Updated time", () => {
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
    expect(html).toContain("ds-description-list--inline ds-description-list--compact ds-description-list--term-wide ds-description-list--align-end")
    expect(html).toContain('<dt class="ds-description-list__term"><span class="ds-text ds-text--paragraph-sm">Gemini, 5-hour</span></dt><dd class="ds-description-list__details"><span class="ds-description-list__value"><span class="ds-text ds-text--paragraph-sm ds-text--numeric whitespace-nowrap">69%</span>')
    expect(html).toContain('<dt class="ds-description-list__term"><span class="ds-text ds-text--paragraph-sm">Gemini, Weekly</span></dt><dd class="ds-description-list__details"><span class="ds-description-list__value"><span class="ds-text ds-text--paragraph-sm ds-text--tone-warning ds-text--numeric whitespace-nowrap">70%</span>')
    expect(html).toContain('<dt class="ds-description-list__term"><span class="ds-text ds-text--paragraph-sm">Claude &amp; GPT, 5-hour</span></dt><dd class="ds-description-list__details"><span class="ds-description-list__value"><span class="ds-text ds-text--paragraph-sm ds-text--tone-error ds-text--numeric whitespace-nowrap">90%</span>')
    expect(html).toContain('<dt class="ds-description-list__term"><span class="ds-text ds-text--paragraph-sm">Balance</span></dt><dd class="ds-description-list__details"><span class="ds-description-list__value"><span class="ds-text ds-text--paragraph-sm ds-text--numeric whitespace-nowrap">$1.20</span>')
    expect(html).toContain('<dt class="ds-description-list__term">Updated</dt><dd class="ds-description-list__details"><span class="ds-description-list__value"><span class="ds-text ds-text--paragraph-sm ds-text--tone-neutral ds-text--numeric whitespace-nowrap">')
  })

  it("renders Reading state when no reading exists yet", () => {
    const provider = stubProvider("claude", "Claude")
    const html = renderToStaticMarkup(<ProviderCard provider={provider} reading={undefined} />)
    expect(html).toContain("Reading…")
    expect(html).not.toContain("<dl")
  })
})
