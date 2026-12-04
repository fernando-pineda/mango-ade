import { cloneElement } from "react"
import { FormSection, Icon, Stack, Text } from "rift-ds"

export function SettingsGroup({ title, children, ...props }: Omit<React.ComponentProps<"section">, "title"> & { title: string }) {
  return (
    <FormSection className="mb-6" headingLevel={3} title={title} {...props}>
      {children}
    </FormSection>
  )
}

export function SettingsRow({
  icon,
  title,
  detail,
  footer,
  render = <div />,
  children,
  ...props
}: Omit<React.ComponentProps<"div">, "title" | "className"> & {
  icon: React.ReactNode
  title: React.ReactNode
  detail?: React.ReactNode
  footer?: React.ReactNode
  render?: React.ReactElement<React.HTMLAttributes<HTMLElement>>
}) {
  return cloneElement(
    render,
    { ...props, className: "flex flex-wrap items-center gap-x-3 gap-y-2" },
    <>
      <span className="flex shrink-0">{typeof icon === "string" ? <Icon name={icon} size="500" tone="neutral" /> : icon}</span>
      <Stack className="min-w-40 flex-1" gap="050">
        <Text as="div" tier="paragraph-sm" truncate>
          {title}
        </Text>
        {detail ? (
          <Text as="div" className="break-words" tier="caption" tone="neutral">
            {detail}
          </Text>
        ) : null}
      </Stack>
      {children ? (
        <Stack className="ml-auto shrink-0" direction="row" gap="200">
          {children}
        </Stack>
      ) : null}
      {footer ? <div className="w-full pl-8">{footer}</div> : null}
    </>,
  )
}
