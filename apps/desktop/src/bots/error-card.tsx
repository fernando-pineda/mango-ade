import { Alert, Button, Stack, Text } from "rift-ds"

import { formatBotApiError } from "./error-format"

export function BotApiErrorCard({
  error,
  retrying = false,
  retryDisabled = false,
  statusLabel = null,
  onRetry,
  onDismiss,
}: {
  error: string
  tone?: "desktop" | "mobile"
  retrying?: boolean
  retryDisabled?: boolean
  statusLabel?: string | null
  onRetry?: () => void
  onDismiss?: () => void
}) {
  const formatted = formatBotApiError(error)
  const detail = formatted.detail && formatted.detail !== formatted.summary ? formatted.detail : null

  return (
    <Alert
      action={
        onRetry || onDismiss ? (
          <Stack direction="row" gap="200" wrap>
            {onRetry ? (
              <Button
                data-bot-error-retry=""
                disabled={retryDisabled || retrying}
                iconLeft="refresh"
                label={retrying ? "Retrying…" : "Retry"}
                loading={retrying}
                size="compact"
                variant="secondary"
                onClick={onRetry}
              />
            ) : null}
            {onDismiss ? (
              <Button data-bot-error-dismiss="" iconLeft="close" label="Dismiss" size="compact" variant="tertiary" onClick={onDismiss} />
            ) : null}
          </Stack>
        ) : undefined
      }
      data-bot-error-card=""
      data-retryable={formatted.retryable ? "true" : "false"}
      description={
        statusLabel || detail ? (
          <Stack gap="100">
            {statusLabel ? (
              <Text as="span" data-bot-error-status="" tier="overline" tone="neutral">
                {statusLabel}
              </Text>
            ) : null}
            {detail ? <Text tier="paragraph-sm">{detail}</Text> : null}
          </Stack>
        ) : undefined
      }
      title={formatted.summary}
      variant="error"
    />
  )
}
