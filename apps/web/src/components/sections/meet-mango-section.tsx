import { motion } from "motion/react"
import { MEET_MANGO_VIDEO } from "@/data/homepage"

export function MeetMangoSection() {
  return (
    <section
      id="meet-mango"
      aria-labelledby="meet-mango-heading"
      className="mx-auto w-full max-w-7xl scroll-mt-20 px-5 pt-16 sm:px-8 sm:pt-24"
    >
      <motion.div
        initial={{ opacity: 0, y: 16 }}
        whileInView={{ opacity: 1, y: 0 }}
        viewport={{ once: true, amount: 0.4 }}
        transition={{ duration: 0.45 }}
        className="mb-6 flex flex-wrap items-end justify-between gap-4"
      >
        <div>
          <p className="font-mono text-xs tracking-[0.18em] text-muted-foreground uppercase">Mango 2.0</p>
          <h2
            id="meet-mango-heading"
            className="font-display mt-2 text-3xl leading-[1.12] font-[450] tracking-tight text-balance sm:text-4xl"
          >
            Meet Mango
          </h2>
        </div>
        <p className="max-w-md text-base leading-relaxed text-muted-foreground text-pretty">
          A one-minute tour of persistent agents, the Tasks Kanban, the floating agent browser, and the iOS app, recorded from the real app.
        </p>
      </motion.div>

      <motion.div
        initial={{ opacity: 0, y: 22 }}
        whileInView={{ opacity: 1, y: 0 }}
        viewport={{ once: true, amount: 0.25 }}
        transition={{ duration: 0.5, delay: 0.06 }}
        className="overflow-hidden rounded-3xl bg-black shadow-(--custom-shadow-lifted) ring-1 ring-border/60"
      >
        <video
          controls
          playsInline
          preload="metadata"
          poster={MEET_MANGO_VIDEO.poster}
          width={MEET_MANGO_VIDEO.width}
          height={MEET_MANGO_VIDEO.height}
          aria-label="Meet Mango, the Mango 2.0 product video"
          className="block aspect-video h-auto w-full bg-black"
        >
          <source src={MEET_MANGO_VIDEO.src} type="video/mp4" />
        </video>
      </motion.div>
    </section>
  )
}
