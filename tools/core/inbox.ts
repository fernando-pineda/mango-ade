export type InboxMessage = {
  id: number;
  from: number | null;
  to: number;
  text: string;
  sent_at_ms: number;
};

export const INBOX_TIMEOUT_MS = 500;

// Non-blocking read of this session's mango inbox; takes (marks read) whatever is pending.
// Returns null outside Mango sessions, "error" on any failure (the daemon may already
// have marked messages read), or the parsed message list.
export function pendingInbox(env: Record<string, string | undefined> = process.env, timeoutMs = INBOX_TIMEOUT_MS): InboxMessage[] | "error" | null {
  if (!env.MANGO_SESSION) return null;
  try {
    const res = Bun.spawnSync(["mango", "inbox", "--json"], { env, timeout: timeoutMs, stdout: "pipe", stderr: "ignore" });
    if (res.exitCode !== 0) return "error";
    const parsed: unknown = JSON.parse(res.stdout.toString());
    if (!Array.isArray(parsed)) return "error";
    return parsed.filter(
      (item): item is InboxMessage =>
        typeof item === "object" && item !== null && typeof (item as InboxMessage).text === "string",
    );
  } catch {
    return "error";
  }
}

export function formatInboxMessages(messages: readonly InboxMessage[]): string {
  const lines = messages.map((m) => `- from ${m.from ?? "outside"} (${new Date(m.sent_at_ms).toISOString()}): ${m.text}`);
  return ["New messages for this session (`mango inbox`; marked as read):", ...lines].join("\n");
}
