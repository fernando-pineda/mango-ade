import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"

import { renderToStaticMarkup } from "react-dom/server"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

import { ModsList } from "@/settings/mods-section"

import { modApi } from "./api"
import { BUNDLED } from "./bundled"
import { loadMods, withUserMods, type ModSource } from "./loader"
import { derive } from "./store"

let folder = ""

beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), "mango-mods-"))
})

afterAll(async () => {
  await rm(folder, { recursive: true })
})

async function userMod(name: string, source: string): Promise<ModSource> {
  await mkdir(join(folder, name), { recursive: true })
  const file = join(folder, name, "index.js")
  await writeFile(file, source)
  return { name, origin: "user", location: join(folder, name), load: () => import(/* @vite-ignore */ pathToFileURL(file).href) }
}

const api = () => modApi({}, () => undefined)

describe("mods loader", () => {
  it("loads a mod written after the app was built and keeps the others when some fail", async () => {
    const sources = [
      await userMod("good", "export default () => ({ programIcons: { fake: () => null } })"),
      await userMod("syntax", "export default () => ({"),
      await userMod("throws", "export default () => { throw new Error('no fake key') }"),
      await userMod("no-default", "export const mod = 1"),
      await userMod("unknown-key", "export default () => ({ sidebar: () => null })"),
      { name: "no-index", origin: "user", location: join(folder, "no-index"), error: "index.js is missing", load: () => Promise.reject(new Error("imported")) } satisfies ModSource,
    ]
    const mods = await loadMods(sources, api)
    const errors = Object.fromEntries(mods.map((mod) => [mod.name, mod.error]))
    expect(errors.good).toBeNull()
    expect(errors.syntax).toMatch(/./)
    expect(errors.throws).toBe("no fake key")
    expect(errors["no-default"]).toContain("index.js must export a default function")
    expect(errors["unknown-key"]).toContain("sidebar")
    expect(errors["no-index"]).toBe("index.js is missing")
    expect(derive(mods).programIcons.has("fake")).toBe(true)
    expect(derive(mods).failed).toBe(5)
  })

  it("lets a user mod replace the bundled mod of the same name unless it fails", async () => {
    const bundled = await loadMods(BUNDLED, api)
    const replacement = await loadMods([await userMod("program-icons", "export default () => ({ programIcons: { only: () => null } })")], api)
    const replaced = withUserMods(bundled, replacement)
    expect(replaced.filter((mod) => mod.name === "program-icons").map((mod) => mod.origin)).toEqual(["user"])
    expect([...derive(replaced).programIcons.keys()]).toEqual(["only"])

    const broken = await loadMods([await userMod("host-usage", "export default () => ({")], api)
    const kept = derive(withUserMods(bundled, broken))
    expect(kept.machines.map((filler) => filler.name)).toEqual(["host-usage"])
    expect(kept.mods.filter((mod) => mod.name === "host-usage").map((mod) => [mod.origin, mod.error === null])).toEqual([
      ["bundled", true],
      ["user", false],
    ])
  })

  it("shows each failed mod and the config error in Settings", async () => {
    const mods = await loadMods([await userMod("throws-too", "export default () => { throw new Error('broken on purpose') }")], api)
    const html = renderToStaticMarkup(<ModsList configError="config.toml: expected a table" mods={mods} />)
    expect(html).toContain('data-mod="throws-too"')
    expect(html).toContain('data-mod-state="failed"')
    expect(html).toContain("broken on purpose")
    expect(html).toContain("config.toml: expected a table")
  })
})
