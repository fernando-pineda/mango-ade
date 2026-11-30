import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"

import { renderToStaticMarkup } from "react-dom/server"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

import { modApi } from "../../api"
import { BUNDLED } from ".."
import { UsageBar, type Reading } from "./footer"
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
})
