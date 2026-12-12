import {
  customComponents,
  deleteCustomComponent,
  saveCustomComponent,
  setCustomComponentEnabled,
  type CustomComponent,
  type CustomComponentSpec,
} from "@/bots/ipc"
import type { PlaceId } from "@/lib/ipc"
import { createStore } from "@/lib/store"

export type PlaceComponents = { components: readonly CustomComponent[] | null; error: string | null }

const EMPTY: PlaceComponents = { components: null, error: null }

const loads = new Map<PlaceId, number>()

export const customComponentsStore = createStore<ReadonlyMap<PlaceId, PlaceComponents>>(new Map())

function patch(place: PlaceId, change: Partial<PlaceComponents>): void {
  const current = customComponentsStore.get()
  customComponentsStore.set(new Map(current).set(place, { ...(current.get(place) ?? EMPTY), ...change }))
}

export async function loadCustomComponents(place: PlaceId): Promise<void> {
  const load = (loads.get(place) ?? 0) + 1
  loads.set(place, load)
  try {
    const components = await customComponents(place)
    if (loads.get(place) === load) patch(place, { components, error: null })
  } catch (failure) {
    if (loads.get(place) === load) patch(place, { error: String(failure) })
  }
}

function replace(place: PlaceId, saved: CustomComponent): void {
  const components = customComponentsStore.get().get(place)?.components ?? []
  const others = components.filter((component) => component.slug !== saved.slug)
  patch(place, { components: [...others, saved].sort((a, b) => a.name.localeCompare(b.name) || a.slug.localeCompare(b.slug)), error: null })
}

export async function storeCustomComponent(place: PlaceId, spec: CustomComponentSpec, baseUpdatedAtMs: number | null): Promise<CustomComponent> {
  const saved = await saveCustomComponent(place, spec, baseUpdatedAtMs)
  replace(place, saved)
  return saved
}

export async function enableCustomComponent(place: PlaceId, slug: string, enabled: boolean): Promise<void> {
  replace(place, await setCustomComponentEnabled(place, slug, enabled))
}

export async function removeCustomComponent(place: PlaceId, slug: string): Promise<void> {
  await deleteCustomComponent(place, slug)
  const components = customComponentsStore.get().get(place)?.components ?? []
  patch(place, { components: components.filter((component) => component.slug !== slug) })
}

export function specOf(component: CustomComponent): CustomComponentSpec {
  return {
    slug: component.slug,
    name: component.name,
    description: component.description,
    props: component.props,
    template: component.template,
    sampleData: component.sampleData,
    enabled: component.enabled,
  }
}
