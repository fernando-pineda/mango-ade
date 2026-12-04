import { cloneElement } from "react"
import { FormSection, Icon, Stack, Text } from "rift-ds"

import "./settings.css"

export function SettingsGroup({ title, children, ...props }: Omit<React.ComponentProps<"section">, "title"> & { title: string }) {
  return (
    <FormSection className="settings-group" headingLevel={3} title={title} {...props}>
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
    { ...props, className: "settings-row" },
    <>
      <span className="settings-row-icon">{typeof icon === "string" ? <Icon name={icon} size="500" tone="neutral" /> : icon}</span>
      <Stack className="settings-row-body" gap="050">
        <Text as="div" tier="paragraph-sm" truncate>
          {title}
        </Text>
        {detail ? (
          <Text as="div" className="settings-row-detail" tier="caption" tone="neutral">
            {detail}
          </Text>
        ) : null}
      </Stack>
      {children ? (
        <Stack className="settings-row-actions" direction="row" gap="200">
          {children}
        </Stack>
      ) : null}
      {footer ? <div className="settings-row-footer">{footer}</div> : null}
    </>,
  )
}
