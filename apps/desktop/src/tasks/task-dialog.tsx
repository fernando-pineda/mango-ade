import { RiDeleteBinLine } from "@remixicon/react"
import { useState } from "react"

import { BotAvatar } from "@/bots/bot-avatar"
import { botKey, botsStore, type PlaceBots } from "@/bots/store"
import { Button } from "@/components/base/buttons/button"
import { Input } from "@/components/base/input/input"
import { Modal, ModalBody, ModalFooter, ModalHeader, useModalClose } from "@/components/base/modal/modal"
import { Select, SelectItem } from "@/components/base/select/select"
import { Textarea } from "@/components/base/textarea/textarea"
import { PendingGlyph } from "@/components/pending-glyph"
import { PlaceSwitch } from "@/components/place-switch"
import type { PlaceId, PlaceSnapshot } from "@/lib/ipc"
import { placesStore, type SessionEntry } from "@/state/places"

import { COLUMNS, PRIORITIES, connectedPlaces, emptySpec, specOf, taskPatch } from "./board"
import { TASK_PRIORITIES, TASK_STATUSES, type WorkTaskSpec } from "./ipc"
import { PlaceTag } from "./place-tag"
import { createTask, removeTask, taskEditorStore, taskFilterStore, updateTask, type TaskEditor } from "./store"

const NONE = "none"

function pick<T extends string>(values: readonly T[], next: unknown): T | null {
  return values.find((value) => value === next) ?? null
}

export function placeWorkers(
  place: PlaceId,
  sessions: Iterable<SessionEntry>,
  owner: number | null,
): SessionEntry[] {
  return [...sessions]
    .filter((entry) => entry.place === place)
    .sort(
      (a, b) =>
        Number(b.session.ownerBot === owner && owner !== null) - Number(a.session.ownerBot === owner && owner !== null) ||
        a.session.name.localeCompare(b.session.name),
    )
}

export function TaskForm({
  editor,
  places,
  botsByPlace,
  sessions,
  defaultBot,
  onDone,
}: {
  editor: TaskEditor
  places: readonly PlaceSnapshot[]
  botsByPlace: ReadonlyMap<PlaceId, PlaceBots>
  sessions: Iterable<SessionEntry>
  defaultBot: number | null
  onDone: () => void
}) {
  const { task } = editor
  const [place, setPlace] = useState(editor.place)
  const [spec, setSpec] = useState<WorkTaskSpec>(() => (task === null ? emptySpec(editor.status, defaultBot) : specOf(task)))
  const bots = botsByPlace.get(place)?.bots ?? []
  const workers = placeWorkers(place, sessions, spec.botId)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const close = useModalClose()
  const change = (next: Partial<WorkTaskSpec>) => {
    setSpec((current) => ({ ...current, ...next }))
  }
  const knownWorker = spec.workerSessionId === null || workers.some((entry) => entry.session.id === spec.workerSessionId)

  const run = (work: Promise<unknown>) => {
    setBusy(true)
    setError(null)
    work.then(
      () => {
        setBusy(false)
        onDone()
      },
      (failure: unknown) => {
        setBusy(false)
        setError(String(failure))
      },
    )
  }

  const submit = (event: React.SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault()
    const next = { ...spec, title: spec.title.trim(), description: spec.description.trim() }
    if (next.title === "") {
      setError("Enter a task title.")
      return
    }
    if (task === null) {
      run(createTask(place, next))
      return
    }
    const patch = taskPatch(task, next)
    run(Object.keys(patch).length === 0 ? Promise.resolve() : updateTask(place, task.id, patch))
  }

  return (
    <form className="flex min-h-0 flex-1 flex-col" data-task-form="" onSubmit={submit}>
      <ModalBody className="flex flex-col gap-3">
        {task !== null ? (
          <PlaceTag label={places.find((snapshot) => snapshot.place === place)?.label ?? place} />
        ) : places.length > 1 ? (
          <PlaceSwitch
            places={places}
            value={place}
            onValueChange={(next) => {
              setPlace(next)
              change({ botId: null, workerSessionId: null, workerName: null })
            }}
          />
        ) : null}
        <Input
          autoFocus
          label="Title"
          name="title"
          placeholder="Ship the release notes"
          value={spec.title}
          onChange={(title) => {
            change({ title })
          }}
        />
        <Textarea
          label="Description"
          name="description"
          placeholder="What done looks like, links, notes."
          rows={3}
          value={spec.description}
          onChange={(description) => {
            change({ description })
          }}
        />
        <div className="grid grid-cols-2 gap-2.5">
          <Select
            label="Status"
            value={spec.status}
            onChange={(next) => {
              const status = pick(TASK_STATUSES, next)
              if (status !== null) change({ status })
            }}
          >
            {COLUMNS.map((column) => (
              <SelectItem key={column.status} id={column.status}>
                {column.label}
              </SelectItem>
            ))}
          </Select>
          <Select
            label="Priority"
            value={spec.priority}
            onChange={(next) => {
              const priority = pick(TASK_PRIORITIES, next)
              if (priority !== null) change({ priority })
            }}
          >
            {PRIORITIES.map((entry) => (
              <SelectItem key={entry.priority} id={entry.priority}>
                {entry.label}
              </SelectItem>
            ))}
          </Select>
        </div>
        <Select
          label="Agent"
          value={spec.botId === null ? NONE : String(spec.botId)}
          onChange={(next) => {
            change({ botId: next === NONE || next === null ? null : Number(next) })
          }}
        >
          <SelectItem id={NONE} textValue="No agent">
            No agent
          </SelectItem>
          {bots.map((listed) => (
            <SelectItem key={listed.bot.id} id={String(listed.bot.id)} textValue={listed.bot.spec.name}>
              <span className="flex min-w-0 items-center gap-2">
                <BotAvatar avatar={listed.bot.spec.avatar} size={18} still />
                <span className="truncate">{listed.bot.spec.name}</span>
              </span>
            </SelectItem>
          ))}
        </Select>
        <Select
          label="Assigned worker"
          value={spec.workerSessionId === null ? NONE : String(spec.workerSessionId)}
          onChange={(next) => {
            change({ workerSessionId: next === NONE || next === null ? null : Number(next) })
          }}
        >
          <SelectItem id={NONE} textValue="Unassigned">
            Unassigned
          </SelectItem>
          {knownWorker || spec.workerSessionId === null ? null : (
            <SelectItem id={String(spec.workerSessionId)} textValue={task?.workerName ?? "Ended worker"}>
              {task?.workerName ?? "Ended worker"} (ended)
            </SelectItem>
          )}
          {workers.map((entry) => (
            <SelectItem key={entry.key} id={String(entry.session.id)} textValue={entry.session.name}>
              <span className="flex min-w-0 items-center justify-between gap-2">
                <span className="truncate">{entry.session.name}</span>
                <span className="shrink-0 text-text-tertiary">{entry.session.program ?? `#${String(entry.session.id)}`}</span>
              </span>
            </SelectItem>
          ))}
        </Select>
      </ModalBody>
      {error === null ? null : (
        <p className="break-words px-4 pt-2 text-body-2-regular text-text-destructive" role="alert">
          {error}
        </p>
      )}
      <ModalFooter className="sm:justify-between">
        {task === null ? (
          <span />
        ) : (
          <Button
            className="text-text-destructive"
            disabled={busy}
            leadingIcon={RiDeleteBinLine}
            variant="quiet"
            onClick={() => {
              run(removeTask(place, task.id))
            }}
          >
            Delete
          </Button>
        )}
        <div className="flex flex-col-reverse gap-2 sm:flex-row">
          <Button variant="secondary" onClick={close}>
            Cancel
          </Button>
          <Button aria-busy={busy || undefined} disabled={busy} leadingIcon={busy ? PendingGlyph : undefined} type="submit">
            {task === null ? "Create task" : "Save"}
          </Button>
        </div>
      </ModalFooter>
    </form>
  )
}

export function TaskDialog() {
  const editor = taskEditorStore.use((current) => current)
  const byPlace = botsStore.use((current) => current)
  const sessions = placesStore.use((state) => state.sessions)
  const allPlaces = placesStore.use((state) => state.places)
  const agent = taskFilterStore.use((filter) => filter.agent)
  const close = () => {
    taskEditorStore.set(null)
  }
  const bots = editor === null ? [] : (byPlace.get(editor.place)?.bots ?? [])
  const defaultBot = editor === null ? null : (bots.find((listed) => botKey(editor.place, listed.bot.id) === agent)?.bot.id ?? null)
  return (
    <Modal className="max-h-[calc(100dvh-2rem)]" isOpen={editor !== null} size="md" onOpenChange={(open) => {
      if (!open) close()
    }}>
      <ModalHeader title={editor?.task == null ? "New task" : `Edit ${editor.task.title}`} />
      {editor === null ? null : (
        <TaskForm
          key={`${editor.place}-${String(editor.task?.id ?? "new")}`}
          botsByPlace={byPlace}
          defaultBot={defaultBot}
          editor={editor}
          places={connectedPlaces(allPlaces)}
          sessions={sessions.values()}
          onDone={close}
        />
      )}
    </Modal>
  )
}
