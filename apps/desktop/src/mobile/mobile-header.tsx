import type { ReactNode } from "react"
import { Banner, ChatHeader, IconButton, Stack, Text } from "rift-ds"

export function MobileHeader({
  title,
  subtitle,
  leadingExtra,
  trailing,
  onOpenDrawer,
}: {
  title: string
  subtitle?: string | null
  leadingExtra?: ReactNode
  trailing?: ReactNode
  onOpenDrawer: () => void
}) {
  return (
    <ChatHeader
      actions={trailing}
      className="mobile-safe-top shrink-0"
      data-slot="mobile-header"
      title={
        <Stack align="center" className="min-w-0 flex-1" direction="row" gap="200">
          <IconButton
            data-mobile-drawer-toggle=""
            icon="menu"
            label="Open navigation drawer"
            tooltip={false}
            variant="tertiary"
            onClick={onOpenDrawer}
          />
          {leadingExtra}
          <Stack className="min-w-0 flex-1" gap="050">
            <Text as="span" truncate weight="emphasis">
              {title}
            </Text>
            {subtitle ? (
              <Text as="span" tier="caption" tone="neutral" truncate>
                {subtitle}
              </Text>
            ) : null}
          </Stack>
        </Stack>
      }
    />
  )
}

export function MobileOfflineBanner({ message }: { message: string | null }) {
  if (message === null) return null
  return (
    <Banner data-mobile-offline-banner="" icon="cloud_off" variant="warning">
      {message}
    </Banner>
  )
}
