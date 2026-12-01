import { motion } from "motion/react"
import { CopyInstallButton, PillLink } from "@/components/ui/pill-button"
import { GITHUB_URL } from "@/data/homepage"

export function CtaSection() {
  return (
    <section
      id="install"
      className="mx-auto mb-24 w-full max-w-7xl px-5 sm:mb-48 sm:px-8"
    >
      <motion.div
        initial={{ opacity: 0, y: 18 }}
        whileInView={{ opacity: 1, y: 0 }}
        viewport={{ once: true, amount: 0.35 }}
        transition={{ duration: 0.5 }}
        className="flex flex-col items-center gap-10 py-14 text-center sm:gap-12 sm:py-20 sm:pt-0"
      >
        <h2 className="font-display text-4xl font-[450] tracking-tight text-balance sm:text-6xl">
          Your agent workspace
          <br />
          is one command away.
        </h2>

        <div className="flex flex-col items-center justify-center gap-3 sm:flex-row">
          <CopyInstallButton />
          <PillLink href={GITHUB_URL} variant="secondary" size="md" external className="px-5">
            View on GitHub
          </PillLink>
        </div>
      </motion.div>
    </section>
  )
}
