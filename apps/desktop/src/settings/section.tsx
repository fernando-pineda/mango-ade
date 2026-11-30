export function SectionTitle({ title, detail }: { title: string; detail: string }) {
  return (
    <div className="mb-4 flex flex-col gap-1">
      <h2 className="text-[15px] font-medium">{title}</h2>
      <p className="text-muted-foreground">{detail}</p>
    </div>
  )
}

export function Panel({ children, ...props }: React.ComponentProps<"div">) {
  return (
    <div className="mb-3 flex flex-col gap-2 rounded-lg border bg-card/40 p-3" {...props}>
      {children}
    </div>
  )
}
