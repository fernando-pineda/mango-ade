import { useEffect, useState } from "react"
import { GitHubMark, MangoMark } from "@/components/icons/brand-icons"
import { PillLink } from "@/components/ui/pill-button"
import { DOCS_URL, GITHUB_URL } from "@/data/homepage"
import { cn } from "@/lib/cn"

const NAV_ITEMS = [
  { label: "Meet Mango", href: "#meet-mango", external: false },
  { label: "Agents", href: "#workspace", external: false },
  { label: "Apps", href: "#apps", external: false },
  { label: "Design", href: "#design", external: false },
  { label: "Tasks", href: "#tasks", external: false },
  { label: "iOS", href: "#companion", external: false },
  { label: "Docs", href: DOCS_URL, external: true },
] as const

export function SiteHeader() {
  const [scrolled, setScrolled] = useState(false)

  useEffect(() => {
    const onScroll = () => {
      setScrolled(window.scrollY > 12)
    }
    onScroll()
    window.addEventListener("scroll", onScroll, { passive: true })
    return () => {
      window.removeEventListener("scroll", onScroll)
    }
  }, [])

  return (
    <header
      className={cn(
        "sticky top-0 z-50 border-b bg-background/90 backdrop-blur-md transition-colors duration-200",
        scrolled ? "border-border/70" : "border-transparent",
      )}
    >
      <div className="mx-auto flex h-16 max-w-7xl items-center justify-between gap-4 px-5 sm:px-8">
        <a
          href="#top"
          aria-label="Mango home"
          className="flex items-center gap-2 transition-opacity hover:opacity-80"
        >
          <MangoMark className="size-6" />
          <span className="font-display text-lg font-semibold tracking-tight select-none">
            Mango
          </span>
        </a>

        <div className="flex items-center gap-5">
          <nav aria-label="Primary" className="hidden items-center gap-7 md:flex">
            {NAV_ITEMS.map((item) => (
              <a
                key={item.label}
                href={item.href}
                target={item.external ? "_blank" : undefined}
                rel={item.external ? "noreferrer noopener" : undefined}
                className="text-sm text-muted-foreground transition-colors duration-100 hover:text-foreground"
              >
                {item.label}
              </a>
            ))}
          </nav>

          <div className="flex items-center gap-2">
            <PillLink
              href={GITHUB_URL}
              variant="ghost"
              size="icon"
              external
              ariaLabel="Mango on GitHub"
              className="mr-1 max-[380px]:hidden"
            >
              <GitHubMark className="size-4" />
            </PillLink>
            <PillLink href="#companion" variant="secondary" size="sm">
              iOS App
            </PillLink>
            <PillLink href="#install" variant="primary" size="sm">
              Download
            </PillLink>
          </div>
        </div>
      </div>
    </header>
  )
}
