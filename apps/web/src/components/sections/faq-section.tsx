import { useState, type SyntheticEvent } from "react"
import { AnimatePresence, motion } from "motion/react"
import { ChevronDown } from "@/components/animate-ui/icons/chevron-down"
import { Sparkles } from "@/components/animate-ui/icons/sparkles"
import { ArrowRightIcon } from "@/components/icons/brand-icons"
import { answerMangoQuestion, FAQ_ITEMS } from "@/data/homepage"
import { cn } from "@/lib/cn"

export function FaqSection() {
  const [openIndex, setOpenIndex] = useState<number | null>(null)
  const [question, setQuestion] = useState("")
  const [customReply, setCustomReply] = useState<{
    readonly prompt: string
    readonly answer: string
  } | null>(null)

  const handleSubmit = (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault()
    const trimmed = question.trim()
    if (!trimmed) return
    setCustomReply({ prompt: trimmed, answer: answerMangoQuestion(trimmed) })
    setQuestion("")
  }

  return (
    <section id="faq" className="mx-auto mt-28 w-full max-w-7xl px-5 sm:mt-40 sm:px-8">
      <div className="grid gap-10 lg:grid-cols-[1fr_2fr] lg:gap-20">
        <header>
          <h2 className="font-display text-3xl font-[450] tracking-tight text-balance sm:text-4xl">
            Questions
          </h2>
          <p className="mt-3 max-w-xs text-muted-foreground text-pretty">
            The short ones are here. For anything else, ask Mango below.
          </p>
        </header>

        <div className="-mt-4">
          <div className="flex w-full flex-col">
            {FAQ_ITEMS.map((item, idx) => {
              const isOpen = openIndex === idx
              return (
                <div key={item.question} className="border-b border-border/70">
                  <button
                    type="button"
                    aria-expanded={isOpen}
                    onClick={() => {
                      setOpenIndex(isOpen ? null : idx)
                    }}
                    className="flex w-full cursor-pointer items-center justify-between gap-4 py-5 text-left text-[15px] font-normal text-foreground transition-opacity hover:opacity-80"
                  >
                    <span>{item.question}</span>
                    <ChevronDown
                      size={16}
                      className={cn(
                        "shrink-0 text-muted-foreground transition-transform duration-300",
                        isOpen ? "rotate-180" : "rotate-0",
                      )}
                    />
                  </button>

                  <AnimatePresence initial={false}>
                    {isOpen ? (
                      <motion.div
                        initial={{ height: 0, opacity: 0 }}
                        animate={{ height: "auto", opacity: 1 }}
                        exit={{ height: 0, opacity: 0 }}
                        transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
                        className="overflow-hidden"
                      >
                        <p className="pb-5 pr-8 text-sm leading-relaxed text-muted-foreground text-pretty">
                          {item.answer}
                        </p>
                      </motion.div>
                    ) : null}
                  </AnimatePresence>
                </div>
              )
            })}
          </div>

          <form
            onSubmit={handleSubmit}
            className="flex items-center gap-4 border-b border-border/70 py-5"
          >
            <label htmlFor="ask-mango" className="sr-only">
              Ask anything else about Mango
            </label>
            <input
              id="ask-mango"
              type="text"
              value={question}
              onChange={(event) => {
                setQuestion(event.target.value)
              }}
              placeholder="Ask anything else"
              className="w-full bg-transparent text-[15px] text-foreground placeholder:text-muted-foreground focus:outline-none"
            />
            <button
              type="submit"
              aria-label="Ask Mango"
              className="flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              <ArrowRightIcon className="size-4" />
            </button>
          </form>

          <AnimatePresence>
            {customReply ? (
              <motion.div
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                transition={{ duration: 0.2 }}
                className="mt-4 rounded-xl border border-border/70 bg-card p-4 shadow-(--custom-shadow)"
              >
                <div className="flex items-center gap-2 text-xs text-muted-foreground">
                  <Sparkles size={13} className="text-amber-500" />
                  <span>{customReply.prompt}</span>
                </div>
                <p className="mt-2 text-sm leading-relaxed text-foreground">
                  {customReply.answer}
                </p>
              </motion.div>
            ) : null}
          </AnimatePresence>
        </div>
      </div>
    </section>
  )
}
