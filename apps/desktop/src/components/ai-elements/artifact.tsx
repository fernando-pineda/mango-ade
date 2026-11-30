import type { ComponentProps, HTMLAttributes } from "react"

import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"

export type ArtifactProps = HTMLAttributes<HTMLDivElement>

export const Artifact = ({ className, ...props }: ArtifactProps) => (
  <div className={cn("flex flex-col overflow-hidden rounded-lg border bg-background shadow-sm", className)} {...props} />
)

export type ArtifactHeaderProps = HTMLAttributes<HTMLDivElement>

export const ArtifactHeader = ({ className, ...props }: ArtifactHeaderProps) => (
  <div className={cn("flex items-center justify-between gap-2 border-b bg-muted/50 px-4 py-2", className)} {...props} />
)

export type ArtifactTitleProps = HTMLAttributes<HTMLParagraphElement>

export const ArtifactTitle = ({ className, ...props }: ArtifactTitleProps) => (
  <p className={cn("truncate text-sm font-medium text-foreground", className)} {...props} />
)

export type ArtifactActionsProps = HTMLAttributes<HTMLDivElement>

export const ArtifactActions = ({ className, ...props }: ArtifactActionsProps) => (
  <div className={cn("flex items-center gap-1", className)} {...props} />
)

export type ArtifactActionProps = ComponentProps<typeof Button> & {
  label: string
}

export const ArtifactAction = ({ label, className, size = "icon-sm", variant = "ghost", ...props }: ArtifactActionProps) => (
  <Button
    aria-label={label}
    className={cn("text-muted-foreground hover:text-foreground", className)}
    size={size}
    title={label}
    type="button"
    variant={variant}
    {...props}
  />
)

export type ArtifactContentProps = HTMLAttributes<HTMLDivElement>

export const ArtifactContent = ({ className, ...props }: ArtifactContentProps) => (
  <div className={cn("flex-1 overflow-auto p-4", className)} {...props} />
)
