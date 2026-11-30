import { Item, ItemActions, ItemContent, ItemDescription, ItemFooter, ItemGroup, ItemMedia, ItemTitle } from "@/components/ui/item"

export function SettingsGroup({ title, children, ...props }: React.ComponentProps<"div"> & { title: string }) {
  return (
    <div className="mb-6 flex flex-col gap-1" {...props}>
      <h3 className="text-[12px] font-medium text-muted-foreground">{title}</h3>
      <ItemGroup className="gap-0">{children}</ItemGroup>
    </div>
  )
}

export function SettingsRow({
  icon,
  title,
  detail,
  footer,
  children,
  ...props
}: Omit<React.ComponentProps<typeof Item>, "title" | "className"> & {
  icon: React.ReactNode
  title: React.ReactNode
  detail?: React.ReactNode
  footer?: React.ReactNode
}) {
  return (
    <Item className="gap-x-3 gap-y-2 rounded-none border-0 border-b border-border/60 px-0 py-2.5 last:border-b-0" {...props}>
      <ItemMedia className="text-muted-foreground">{icon}</ItemMedia>
      <ItemContent className="min-w-40 gap-0.5">
        <ItemTitle className="block w-full truncate text-[13px] font-normal">{title}</ItemTitle>
        {detail ? <ItemDescription className="line-clamp-none text-[12px] break-words">{detail}</ItemDescription> : null}
      </ItemContent>
      {children ? <ItemActions className="ml-auto shrink-0">{children}</ItemActions> : null}
      {footer ? <ItemFooter className="pl-7">{footer}</ItemFooter> : null}
    </Item>
  )
}
