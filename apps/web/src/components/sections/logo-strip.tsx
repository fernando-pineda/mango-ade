import { motion } from "motion/react"

const ECOSYSTEM_MARKS = [
  { name: "Claude Code", className: "font-display text-lg font-semibold tracking-tight" },
  { name: "CODEX", className: "text-base font-black tracking-[0.14em]" },
  { name: "Antigravity", className: "text-[17px] font-semibold tracking-tight" },
  { name: "OpenCode", className: "font-mono text-[15px] font-medium tracking-tight" },
  { name: "TAILSCALE", className: "font-mono text-sm tracking-[0.22em]" },
  { name: "tauri 2", className: "font-mono text-base font-medium tracking-tight" },
  { name: "RUST", className: "text-base font-extrabold tracking-[0.08em]" },
  { name: "APPLE SILICON", className: "font-mono text-xs tracking-[0.16em]" },
] as const

export function LogoStrip() {
  return (
    <motion.div
      initial={{ opacity: 0, y: 10 }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once: true, amount: 0.4 }}
      transition={{ duration: 0.45 }}
      className="mx-auto mt-16 w-full max-w-7xl px-5 pb-16 sm:mt-18 sm:px-8 sm:pb-18"
    >
      <ul className="flex w-full list-none flex-wrap items-center justify-between gap-x-6 gap-y-5">
        {ECOSYSTEM_MARKS.map((mark) => (
          <li
            key={mark.name}
            className="flex min-w-24 flex-1 justify-center text-muted-foreground/60 transition-colors hover:text-muted-foreground sm:min-w-30"
          >
            <span className={mark.className}>{mark.name}</span>
          </li>
        ))}
      </ul>
    </motion.div>
  )
}
