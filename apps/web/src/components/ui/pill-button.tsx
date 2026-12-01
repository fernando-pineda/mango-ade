import { useCallback, useState, type ReactNode } from "react"
import { AnimatePresence, motion } from "motion/react"
import { Check } from "@/components/animate-ui/icons/check"
import { Copy } from "@/components/animate-ui/icons/copy"
import { Terminal } from "@/components/animate-ui/icons/terminal"
import { AppleIcon } from "@/components/icons/brand-icons"
import { INSTALL_COMMAND } from "@/data/homepage"
import { cn } from "@/lib/cn"

type PillVariant = "primary" | "secondary" | "ghost"
type PillSize = "sm" | "md" | "icon"

const VARIANT_CLASSES: Record<PillVariant, string> = {
  primary:
    "bg-neutral-800 dark:bg-neutral-100 text-primary-foreground shadow-[var(--custom-shadow-primary)] hover:bg-neutral-700 dark:hover:bg-neutral-200",
  secondary:
    "bg-secondary text-secondary-foreground shadow-[var(--custom-shadow-secondary)] hover:bg-secondary/80 dark:hover:bg-muted-foreground/25",
  ghost:
    "text-muted-foreground hover:bg-muted hover:text-foreground",
}

const SIZE_CLASSES: Record<PillSize, string> = {
  sm: "h-8 px-3 text-sm gap-1.5",
  md: "h-10 px-4 text-[15px] gap-2",
  icon: "size-8",
}

interface PillLinkProps {
  readonly href: string
  readonly children: ReactNode
  readonly variant?: PillVariant
  readonly size?: PillSize
  readonly className?: string
  readonly external?: boolean
  readonly ariaLabel?: string
}

export function PillLink({
  href,
  children,
  variant = "primary",
  size = "md",
  className,
  external = false,
  ariaLabel,
}: PillLinkProps) {
  return (
    <motion.a
      href={href}
      aria-label={ariaLabel}
      target={external ? "_blank" : undefined}
      rel={external ? "noreferrer noopener" : undefined}
      whileTap={{ scale: 0.97 }}
      className={cn(
        "inline-flex shrink-0 cursor-pointer items-center justify-center rounded-full font-medium whitespace-nowrap transition-colors outline-none select-none focus-visible:ring-2 focus-visible:ring-ring/50",
        VARIANT_CLASSES[variant],
        SIZE_CLASSES[size],
        className,
      )}
    >
      {children}
    </motion.a>
  )
}

interface CopyInstallButtonProps {
  readonly className?: string
}

export function CopyInstallButton({ className }: CopyInstallButtonProps) {
  const [copied, setCopied] = useState(false)

  const handleCopy = useCallback(() => {
    void navigator.clipboard.writeText(INSTALL_COMMAND).catch(() => undefined)
    setCopied(true)
    window.setTimeout(() => {
      setCopied(false)
    }, 2200)
  }, [])

  return (
    <motion.button
      type="button"
      onClick={handleCopy}
      whileHover={{ y: -1 }}
      whileTap={{ scale: 0.97 }}
      aria-label="Copy Mango install command"
      className={cn(
        "group inline-flex h-10 shrink-0 cursor-pointer items-center justify-center gap-2 rounded-full bg-neutral-800 px-4 text-[15px] font-medium whitespace-nowrap text-primary-foreground shadow-[var(--custom-shadow-primary)] transition-colors outline-none select-none hover:bg-neutral-700 focus-visible:ring-2 focus-visible:ring-ring/50 dark:bg-neutral-100 dark:hover:bg-neutral-200",
        className,
      )}
    >
      <span className="flex items-center gap-1.5 opacity-80">
        <AppleIcon className="size-3.5" />
        <Terminal size={14} className="text-amber-500 dark:text-amber-600" />
      </span>
      <span>{copied ? "Copied install command" : "Copy install command"}</span>
      <span className="flex size-4 items-center justify-center opacity-75">
        <AnimatePresence mode="wait" initial={false}>
          {copied ? (
            <motion.span
              key="check"
              initial={{ scale: 0.6, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.6, opacity: 0 }}
              transition={{ duration: 0.15 }}
              className="flex items-center text-emerald-400 dark:text-emerald-600"
            >
              <Check size={14} animate />
            </motion.span>
          ) : (
            <motion.span
              key="copy"
              initial={{ scale: 0.6, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.6, opacity: 0 }}
              transition={{ duration: 0.15 }}
              className="flex items-center"
            >
              <Copy size={14} />
            </motion.span>
          )}
        </AnimatePresence>
      </span>
    </motion.button>
  )
}
