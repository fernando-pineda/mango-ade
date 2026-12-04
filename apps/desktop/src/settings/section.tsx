import { Heading, Stack, Text } from "rift-ds"

export function SectionTitle({ title, detail }: { title: string; detail: string }) {
  return (
    <Stack className="mb-4" gap="100">
      <Heading level={2} tier="heading-3">
        {title}
      </Heading>
      <Text tier="paragraph-sm" tone="neutral">
        {detail}
      </Text>
    </Stack>
  )
}
