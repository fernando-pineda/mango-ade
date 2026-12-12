import { RiDeleteBinLine } from "@remixicon/react"
import { useState } from "react"
import * as v from "valibot"

import type { ComponentProp, CustomComponent, CustomComponentSpec } from "@/bots/ipc"
import { CustomUiView } from "@/bots/custom-ui/custom-ui-view"
import { Button } from "@/components/base/buttons/button"
import { Input } from "@/components/base/input/input"
import { Modal, ModalBody, ModalFooter, ModalHeader } from "@/components/base/modal/modal"
import { SegmentedControl, SegmentedControlItem } from "@/components/base/segmented-control/segmented-control"
import { Switch } from "@/components/base/switch/switch"
import { Textarea } from "@/components/base/textarea/textarea"
import { schemeStore } from "@/state/theme"
import { cx } from "@/utils/cx"

const propsSchema = v.array(
  v.object({
    name: v.string(),
    kind: v.picklist(["text", "number", "boolean", "list", "object"]),
    required: v.optional(v.boolean(), false),
    description: v.optional(v.string(), ""),
  }),
)

const STARTER: CustomComponentSpec = {
  slug: "",
  name: "",
  description: "",
  props: [
    { name: "title", kind: "text", required: true, description: "Card heading" },
    { name: "status", kind: "text", required: false, description: "Short status" },
  ],
  template: JSON.stringify({
    type: "card",
    title: "{{title}}",
    children: [{ type: "badge", text: "{{status}}", tone: "success", when: "{{status}}" }],
  }),
  sampleData: JSON.stringify({ title: "Nightly build", status: "Passed" }),
  enabled: true,
}

type Draft = { slug: string; name: string; description: string; props: string; template: string; sampleData: string; enabled: boolean }

function pretty(json: string): string {
  try {
    return JSON.stringify(JSON.parse(json), null, 2)
  } catch {
    return json
  }
}

function draftOf(spec: CustomComponentSpec): Draft {
  return { ...spec, props: JSON.stringify(spec.props, null, 2), template: pretty(spec.template), sampleData: pretty(spec.sampleData || "{}") }
}

function jsonError(text: string): string | null {
  try {
    JSON.parse(text)
    return null
  } catch (failure) {
    return failure instanceof Error ? failure.message : String(failure)
  }
}

export function readProps(text: string): { props: ComponentProp[] } | { error: string } {
  const syntax = jsonError(text)
  if (syntax !== null) return { error: syntax }
  const parsed = v.safeParse(propsSchema, JSON.parse(text))
  return parsed.success ? { props: parsed.output } : { error: "Each prop needs a name and a kind: text, number, boolean, list or object." }
}

function compact(text: string): string {
  return JSON.stringify(JSON.parse(text))
}

export function CustomComponentEditor({
  component,
  creator,
  taken,
  onClose,
  onSave,
  onDelete,
}: {
  component: CustomComponent | null
  creator: string
  taken: readonly string[]
  onClose: () => void
  onSave: (spec: CustomComponentSpec) => Promise<void>
  onDelete: (() => void) | null
}) {
  const [draft, setDraft] = useState<Draft>(() => draftOf(component ?? STARTER))
  const [theme, setTheme] = useState(() => schemeStore.get())
  const [state, setState] = useState<{ saving: boolean; error: string | null }>({ saving: false, error: null })
  const props = readProps(draft.props)
  const templateError = jsonError(draft.template)
  const sampleError = jsonError(draft.sampleData)
  const slugTaken = component === null && taken.includes(draft.slug.trim())
  const ready = draft.name.trim() !== "" && draft.slug.trim() !== "" && !slugTaken && !("error" in props) && templateError === null && sampleError === null
  const change = (field: keyof Draft) => (value: string) => {
    setDraft((current) => ({ ...current, [field]: value }))
  }

  const save = async () => {
    if (!ready || "error" in props) return
    setState({ saving: true, error: null })
    try {
      await onSave({
        slug: draft.slug.trim(),
        name: draft.name.trim(),
        description: draft.description.trim(),
        props: props.props,
        template: compact(draft.template),
        sampleData: compact(draft.sampleData),
        enabled: draft.enabled,
      })
    } catch (failure) {
      setState({ saving: false, error: String(failure) })
    }
  }

  return (
    <Modal aria-label={component === null ? "New custom component" : `Edit ${component.name}`} isOpen size="xl" onOpenChange={(open) => { if (!open) onClose() }}>
      <ModalHeader description={component === null ? "A reusable card agents render with render_ui kind custom." : creator} title={component === null ? "New custom component" : component.name} />
      <ModalBody className="grid min-w-0 gap-4 md:grid-cols-2" >
        <div className="flex min-w-0 flex-col gap-3" data-custom-editor="">
          <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
            <Input label="Name" placeholder="Deploy status" value={draft.name} onChange={change("name")} />
            <Input
              errorMessage="A component with this slug already exists."
              hint={component === null ? "Lowercase letters, digits and dashes." : "The slug cannot change."}
              isDisabled={component !== null}
              isInvalid={slugTaken}
              label="Slug"
              placeholder="deploy-status"
              value={draft.slug}
              onChange={change("slug")}
            />
          </div>
          <Textarea label="Description" placeholder="When agents should use it." rows={2} value={draft.description} onChange={change("description")} />
          <Textarea
            fieldClassName="font-mono text-caption-1-regular"
            hint={"error" in props ? undefined : "JSON list of { name, kind, required, description }."}
            isInvalid={"error" in props}
            label="Props"
            rows={5}
            value={draft.props}
            onChange={change("props")}
          />
          {"error" in props ? <FieldError text={props.error} /> : null}
          <Textarea
            fieldClassName="font-mono text-caption-1-regular"
            hint={templateError === null ? "Node tree: stack, card, text, badge, metric, progress, fields, table, image, divider, link, button, each." : undefined}
            isInvalid={templateError !== null}
            label="Template"
            rows={10}
            value={draft.template}
            onChange={change("template")}
          />
          {templateError === null ? null : <FieldError text={templateError} />}
          <Textarea
            fieldClassName="font-mono text-caption-1-regular"
            isInvalid={sampleError !== null}
            label="Sample data"
            rows={5}
            value={draft.sampleData}
            onChange={change("sampleData")}
          />
          {sampleError === null ? null : <FieldError text={sampleError} />}
          <Switch isSelected={draft.enabled} size="sm" onChange={(enabled) => { setDraft((current) => ({ ...current, enabled })) }}>
            Agents can render it
          </Switch>
        </div>
        <div className="flex min-w-0 flex-col gap-2 md:sticky md:top-0 md:self-start" data-custom-preview="">
          <div className="flex items-center justify-between gap-2">
            <span className="text-body-2-medium text-text-secondary">Preview</span>
            <SegmentedControl
              aria-label="Preview theme"
              selectedKeys={[theme]}
              onSelectionChange={(keys) => {
                setTheme(keys.has("dark") ? "dark" : "light")
              }}
            >
              <SegmentedControlItem id="light">Light</SegmentedControlItem>
              <SegmentedControlItem id="dark">Dark</SegmentedControlItem>
            </SegmentedControl>
          </div>
          <div className={cx(theme, "min-w-0 rounded-2xl border border-separator-border bg-background-full p-3 text-text-primary")} data-preview-theme={theme} style={{ colorScheme: theme }}>
            <CustomUiView data={sampleError === null ? draft.sampleData : "{}"} format={1} name={draft.name} slug={draft.slug} template={draft.template} onSend={null} />
          </div>
          <p className="text-caption-1-regular text-text-tertiary">Buttons are inactive in the preview.</p>
        </div>
      </ModalBody>
      <ModalFooter className="flex-wrap">
        {state.error === null ? null : (
          <p className="me-auto basis-full text-body-2-regular break-words text-text-destructive" role="alert">
            {state.error}
          </p>
        )}
        {onDelete === null ? null : (
          <Button className="me-auto" leadingIcon={RiDeleteBinLine} variant="secondary" onClick={onDelete}>
            Delete
          </Button>
        )}
        <Button variant="secondary" onClick={onClose}>
          Cancel
        </Button>
        <Button disabled={!ready || state.saving} onClick={() => { void save() }}>
          {state.saving ? "Saving…" : "Save"}
        </Button>
      </ModalFooter>
    </Modal>
  )
}

function FieldError({ text }: { text: string }) {
  return (
    <p className="-mt-2 text-caption-1-regular break-words text-text-destructive" role="alert">
      {text}
    </p>
  )
}
