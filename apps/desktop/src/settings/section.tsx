import { Heading, Stack, Text } from "rift-ds"

import "./settings.css"

export function SectionTitle({ title, detail }: { title: string; detail: string }) {
  return (
    <Stack className="settings-section-title" gap="100">
      <Heading level={2} tier="heading-3">
        {title}
      </Heading>
      <Text tier="paragraph-sm" tone="neutral">
        {detail}
      </Text>
    </Stack>
  )
}
