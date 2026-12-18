import { RiAlertFill, RiBarChart2Line } from "@remixicon/react"
import { lazy, Suspense, useRef, useState, type ReactNode } from "react"

import { AgentProgress } from "@/components/application/agent-progress/agent-progress"
import { StatCards, type Stat } from "@/components/application/dashboard/stat-cards"
import { Questionnaire, type QuestionnaireAnswers } from "@/components/application/questionnaire/questionnaire"
import { Carousel, CarouselItem } from "@/components/base/carousel/carousel"
import { Modal, ModalBody, ModalHeader } from "@/components/base/modal/modal"
import { Notification, type NotificationStatus } from "@/components/base/notification/notification"
import type { PlaceId } from "@/lib/ipc"

import { useMediaUrl } from "./attachment-url"
import { chatsStore, isChatBusy, queueChat, sendChat } from "./chat-store"
import { GenerativeUiFallback } from "./generative-ui-fallback"
import { DataTable } from "./generative-ui-table"
import type { MediaSource, Outgoing, Tone, UiComponent, UiMedia } from "./ipc"
import { MediaPlaceholder } from "./media-placeholder"
import { botKey } from "./store"

type MediaOwner = { place: PlaceId; bot: number }

const GenerativeUiChart = lazy(() => import("./generative-ui-chart"))
const GenerativeUiWeather = lazy(() => import("./generative-ui-weather"))
const GenerativeUiPlaces = lazy(() => import("./generative-ui-places"))
const CustomUiView = lazy(() => import("./custom-ui/custom-ui-view").then((module) => ({ default: module.CustomUiView })))
const GenerativeUiOptions = lazy(() => import("./generative-ui-options"))
const WidgetChatCard = lazy(() => import("@/widgets/widget-chat-card").then((module) => ({ default: module.WidgetChatCard })))

const DELTA_COLORS: Record<Tone, Stat["deltaColor"]> = {
  neutral: "neutral",
  info: "neutral",
  success: "lime",
  warning: "neutral",
  danger: "rose",
}

const NOTIFICATION_STATUS: Record<Tone, NotificationStatus> = {
  neutral: "neutral",
  info: "information",
  success: "success",
  warning: "neutral",
  danger: "error",
}

function Frame({ kind, title, caption, children }: { kind?: UiComponent["kind"]; title?: string; caption?: string; children: ReactNode }) {
  return (
    <figure className="flex max-w-full min-w-0 flex-col gap-2" data-ui={kind}>
      {title === undefined ? null : <figcaption className="text-body-2-medium text-text-primary">{title}</figcaption>}
      <div className="overflow-hidden rounded-2xl border border-separator-border bg-background-primary-default shadow-card">{children}</div>
      {caption === undefined ? null : <p className="text-caption-1-regular text-text-secondary">{caption}</p>}
    </figure>
  )
}

function ImageView({ owner, media }: { owner: MediaOwner; media: UiMedia }) {
  const { url, failed } = useMediaUrl(owner.place, owner.bot, media.source)
  const [open, setOpen] = useState(false)
  if (url === null) return <MediaPlaceholder alt={media.alt} failed={failed} />
  return (
    <>
      <button
        aria-label={`Inspect ${media.alt}`}
        className="block w-full cursor-zoom-in outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring"
        data-ui-image=""
        type="button"
        onClick={() => {
          setOpen(true)
        }}
      >
        <img alt={media.alt} className="block max-h-96 w-full object-contain" loading="lazy" src={url} />
      </button>
      {open ? (
        <Modal aria-label={media.title ?? media.alt} isOpen size="xl" onOpenChange={setOpen}>
          <ModalHeader description={media.caption} title={media.title ?? media.alt} />
          <ModalBody>
            <img alt={media.alt} className="max-h-[70dvh] w-full rounded-xl object-contain" src={url} />
          </ModalBody>
        </Modal>
      ) : null}
    </>
  )
}

function VideoView({ owner, media, poster }: { owner: MediaOwner; media: UiMedia; poster?: MediaSource }) {
  const { url, failed } = useMediaUrl(owner.place, owner.bot, media.source)
  const posterUrl = useMediaUrl(owner.place, owner.bot, poster).url
  if (url === null) return <MediaPlaceholder alt={media.alt} failed={failed} />
  return (
    <video
      aria-label={media.alt}
      className="block max-h-96 w-full bg-background-tertiary-default"
      controls
      data-ui-video=""
      playsInline
      poster={posterUrl ?? undefined}
      preload="metadata"
      src={url}
    />
  )
}

function MediaView({ owner, media }: { owner: MediaOwner; media: UiMedia }) {
  return media.kind === "video" ? <VideoView media={media} owner={owner} /> : <ImageView media={media} owner={owner} />
}

function Metrics({ title, items }: Extract<UiComponent, { kind: "metrics" }>) {
  return (
    <section className="flex min-w-0 flex-col gap-2" data-ui="metrics">
      {title === undefined ? null : <h3 className="text-body-2-medium text-text-primary">{title}</h3>}
      <StatCards
        columns={items.length === 1 ? 1 : 2}
        stats={items.map((item) => ({
          icon: RiBarChart2Line,
          label: item.label,
          value: item.value,
          delta: item.delta ?? "",
          deltaColor: DELTA_COLORS[item.tone ?? "neutral"],
        }))}
      />
    </section>
  )
}

function Callout({ tone, title, body }: Extract<UiComponent, { kind: "callout" }>) {
  return (
    <Notification
      className="max-w-full"
      data-ui="callout"
      data-ui-tone={tone}
      description={<span className="whitespace-pre-wrap [overflow-wrap:anywhere]">{body}</span>}
      dismissible={false}
      icon={tone === "warning" ? RiAlertFill : undefined}
      status={NOTIFICATION_STATUS[tone]}
      title={title}
    />
  )
}

export function answersText(questions: Questions["questions"], answers: QuestionnaireAnswers): string {
  return questions
    .map((question) => {
      const answer = answers[question.id]
      const labels = (answer?.values ?? []).map((value) => question.options.find((option) => option.value === value)?.label ?? value)
      const other = answer?.other?.trim() ?? ""
      const picked = other === "" ? labels : [...labels, other]
      return `${question.question}\n${picked.length === 0 ? "(no answer)" : picked.join(", ")}`
    })
    .join("\n\n")
}

type Questions = Extract<UiComponent, { kind: "questionnaire" }>

function useAnswered(owner: MediaOwner, component: UiComponent): boolean {
  return chatsStore.use((chats) => {
    const messages = chats.get(botKey(owner.place, owner.bot))?.messages ?? []
    const index = messages.findIndex((message) => message.parts.some((part) => part.type === "ui" && part.component === component))
    return index >= 0 && messages.slice(index + 1).some((message) => message.role === "user")
  })
}

function submit(owner: MediaOwner, outgoing: Outgoing): Promise<void> {
  const chat = chatsStore.get().get(botKey(owner.place, owner.bot))
  return chat !== undefined && isChatBusy(chat) ? queueChat(owner.place, owner.bot, outgoing, false) : sendChat(owner.place, owner.bot, outgoing)
}

function QuestionnaireCard({ owner, component }: { owner: MediaOwner; component: Questions }) {
  const answered = useAnswered(owner, component)
  const [state, setState] = useState<{ sent: boolean; error: string | null }>({ sent: false, error: null })
  if (answered || state.sent) {
    return <Notification data-ui="questionnaire" description="Your answers went back to the agent." dismissible={false} status="success" title={component.title ?? "Answers sent"} />
  }
  return (
    <section className="flex min-w-0 flex-col gap-2" data-ui="questionnaire">
      {component.title === undefined ? null : <h3 className="text-body-2-medium text-text-primary">{component.title}</h3>}
      <Questionnaire
        questions={component.questions.map((question) => ({
          id: question.id,
          question: question.question,
          select: question.select,
          options: question.options,
          other: question.other,
        }))}
        onComplete={(answers) => {
          setState({ sent: true, error: null })
          submit(owner, { text: answersText(component.questions, answers), images: [], videos: [], files: [] }).catch((failure: unknown) => {
            setState({ sent: false, error: String(failure) })
          })
        }}
      />
      {state.error === null ? null : (
        <p className="text-caption-1-regular text-text-destructive" role="alert">
          Could not send your answers: {state.error}
        </p>
      )}
    </section>
  )
}

type Custom = Extract<UiComponent, { kind: "custom" }>

const pressed = new WeakSet<UiComponent>()

function CustomView({ owner, component, sent }: { owner: MediaOwner; component: Custom; sent: boolean }) {
  return (
    <Lazy kind="custom">
      <CustomUiView
        data={component.data}
        format={component.format}
        name={component.name}
        sent={sent || pressed.has(component)}
        slug={component.slug}
        template={component.template}
        onSend={(text) =>
          submit(owner, { text, images: [], videos: [], files: [] }).then(() => {
            pressed.add(component)
          })
        }
      />
    </Lazy>
  )
}

function CustomWithButtons({ owner, component }: { owner: MediaOwner; component: Custom }) {
  return <CustomView component={component} owner={owner} sent={useAnswered(owner, component)} />
}

function CustomCard({ owner, component }: { owner: MediaOwner; component: Custom }) {
  return component.template.includes('"button"') ? <CustomWithButtons component={component} owner={owner} /> : <CustomView component={component} owner={owner} sent={false} />
}

type DesignOptions = Extract<UiComponent, { kind: "ui_options" }>

export function selectionText(option: DesignOptions["options"][number]): string {
  return `[Selected UI option "${option.title}" (${option.id})]`
}

function selected(component: DesignOptions, text: string): string | undefined {
  return component.options.find((option) => text.includes(selectionText(option)))?.id
}

function useChoice(owner: MediaOwner, component: DesignOptions): string | null {
  return chatsStore.use((chats) => {
    const chat = chats.get(botKey(owner.place, owner.bot))
    const messages = chat?.messages ?? []
    const index = messages.findIndex((message) => message.parts.some((part) => part.type === "ui" && part.component === component))
    const reply = index < 0 ? undefined : messages.slice(index + 1).find((message) => message.role === "user")
    if (reply !== undefined) return selected(component, reply.parts.map((part) => (part.type === "text" ? part.text : "")).join("\n")) ?? ""
    return (chat?.queue ?? []).map((queued) => selected(component, queued.text)).find((id) => id !== undefined) ?? null
  })
}

function OptionsCard({ owner, component }: { owner: MediaOwner; component: DesignOptions }) {
  const replied = useChoice(owner, component)
  const sending = useRef(false)
  const [state, setState] = useState<{ chosen: string | null; error: string | null }>({ chosen: null, error: null })
  if (replied !== null && state.chosen !== null) setState({ chosen: null, error: null })
  return (
    <Lazy kind="ui_options">
      <GenerativeUiOptions
        chosen={replied ?? state.chosen}
        component={component}
        error={state.error}
        owner={owner}
        onChoose={(option) => {
          if (sending.current) return
          sending.current = true
          setState({ chosen: option.id, error: null })
          submit(owner, { text: selectionText(option), images: [], videos: [], files: [] }).then(
            () => {
              sending.current = false
            },
            (failure: unknown) => {
              sending.current = false
              setState({ chosen: null, error: String(failure) })
            },
          )
        }}
      />
    </Lazy>
  )
}

function Lazy({ kind, children }: { kind: UiComponent["kind"]; children: ReactNode }) {
  return <Suspense fallback={<GenerativeUiFallback kind={kind} />}>{children}</Suspense>
}

export function GenerativeUi({ place, bot, component }: MediaOwner & { component: UiComponent }) {
  const owner = { place, bot }
  switch (component.kind) {
    case "image":
      return (
        <Frame caption={component.media.caption} kind="image" title={component.media.title}>
          <MediaView media={component.media} owner={owner} />
        </Frame>
      )
    case "video":
      return (
        <Frame caption={component.media.caption} kind="video" title={component.media.title}>
          <VideoView media={component.media} owner={owner} poster={component.poster} />
        </Frame>
      )
    case "carousel":
      return (
        <section className="flex min-w-0 flex-col gap-2" data-ui="carousel">
          {component.title === undefined ? null : <h3 className="text-body-2-medium text-text-primary">{component.title}</h3>}
          <Carousel aria-label={component.title ?? "Gallery"} gap={12} showArrows={component.items.length > 1}>
            {component.items.map((media, index) => (
              <CarouselItem key={String(index)}>
                <Frame caption={media.caption} title={media.title}>
                  <MediaView media={media} owner={owner} />
                </Frame>
              </CarouselItem>
            ))}
          </Carousel>
        </section>
      )
    case "metrics":
      return <Metrics {...component} />
    case "table":
      return <DataTable {...component} />
    case "callout":
      return <Callout {...component} />
    case "progress":
      return (
        <section className="flex min-w-0 flex-col gap-2" data-ui="progress">
          {component.title === undefined ? null : <h3 className="text-body-2-medium text-text-primary">{component.title}</h3>}
          <AgentProgress completed={component.completed} steps={component.steps} />
        </section>
      )
    case "questionnaire":
      return <QuestionnaireCard component={component} owner={owner} />
    case "chart":
      return (
        <div className="min-w-0" data-ui="chart" data-ui-chart={component.chart}>
          <Lazy kind="chart">
            <GenerativeUiChart {...component} />
          </Lazy>
        </div>
      )
    case "weather":
      return (
        <div className="min-w-0" data-ui="weather">
          <Lazy kind="weather">
            <GenerativeUiWeather {...component} />
          </Lazy>
        </div>
      )
    case "places_map":
      return (
        <Lazy kind="places_map">
          <GenerativeUiPlaces owner={owner} {...component} />
        </Lazy>
      )
    case "custom":
      return <CustomCard component={component} owner={owner} />
    case "ui_options":
      return <OptionsCard component={component} owner={owner} />
    case "widget":
      return (
        <Lazy kind="widget">
          <WidgetChatCard place={place} size={component.size} slug={component.slug} title={component.title} />
        </Lazy>
      )
  }
}
