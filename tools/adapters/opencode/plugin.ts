import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { Plugin } from "@opencode/plugin";

function hookScript(): string {
  const config = process.env.XDG_CONFIG_HOME || join(process.env.HOME || homedir(), ".config");
  return join(config, "mango-tools", "adapters", "opencode", "hooks.ts");
}

function runHook(payload: Record<string, unknown>): { message?: string; verdict?: { deny: string } | "allow" | "ask" } {
  const res = spawnSync("bun", [hookScript()], {
    input: JSON.stringify(payload),
    encoding: "utf8",
    timeout: 8000,
    env: process.env,
  });
  if (res.status !== 0 || !res.stdout.trim()) return {};
  try {
    return JSON.parse(res.stdout.trim());
  } catch {
    return {};
  }
}

function appendSystem(event: any, text: string | undefined) {
  if (text && Array.isArray(event.system)) event.system.push({ type: "text", text });
}

function formatModel(raw: any): string {
  if (typeof raw === "string") return raw;
  if (raw && typeof raw === "object") {
    const provider = raw.providerID ?? raw.provider;
    const id = raw.id ?? raw.modelID ?? raw.model;
    if (provider && id) return `${provider}/${id}`;
    if (id) return String(id);
  }
  return "opencode";
}

type SessionMeta = { cwd: string; mainThread: boolean | undefined };

export default Plugin.define({
  id: "mango-tools",
  async setup(ctx) {
    const initialized = new Set<string>();
    const turnStarts = new Set<string>();
    const sessionPrompts = new Map<string, string>();
    const turnReminders = new Map<string, string>();
    const inboxNotes = new Map<string, string>();
    const models = new Map<string, string>();
    const sessions = new Map<string, SessionMeta>();

    const sessionMeta = async (sid: string, fallbackCwd?: string): Promise<SessionMeta> => {
      const cached = sessions.get(sid);
      if (cached) return cached;
      const info = (await ctx.session.get({ sessionID: sid as any }).catch(() => null)) as any;
      const base = info?.location?.directory ?? info?.directory;
      const directory = base && info?.subpath ? join(base, info.subpath) : base;
      const meta = {
        cwd: String(directory ?? fallbackCwd ?? ctx.location?.directory ?? process.cwd()),
        mainThread: info?.parentID ? false : undefined,
      };
      sessions.set(sid, meta);
      return meta;
    };

    await ctx.session.hook("prompt", async (event: any) => {
      const sid = String(event.sessionID ?? event.session_id ?? "");
      if (sid) turnStarts.add(sid);
    });

    await ctx.session.hook("context", async (event: any) => {
      const sid = String(event.sessionID ?? event.session_id ?? event.id ?? "opencode");
      const model = formatModel(event.model);
      models.set(sid, model);
      const { cwd, mainThread } = await sessionMeta(sid, event.cwd ?? event.directory);

      if (!initialized.has(sid)) {
        initialized.add(sid);
        turnStarts.delete(sid);
        const start = runHook({ hook_event_name: "session", session_id: sid, cwd, model, main_thread: mainThread });
        if (start.message) sessionPrompts.set(sid, start.message);
        const inv = runHook({ hook_event_name: "invocation", session_id: sid, cwd, model, turn_start: true, main_thread: mainThread });
        if (inv.message) turnReminders.set(sid, inv.message);
      } else if (turnStarts.delete(sid)) {
        turnReminders.delete(sid);
        inboxNotes.delete(sid);
        const rem = runHook({ hook_event_name: "invocation", session_id: sid, cwd, model, turn_start: true, main_thread: mainThread });
        if (rem.message) turnReminders.set(sid, rem.message);
      }

      appendSystem(event, sessionPrompts.get(sid));
      appendSystem(event, turnReminders.get(sid));
      appendSystem(event, inboxNotes.get(sid));
    });

    await ctx.tool.hook("execute.before", async (event: any) => {
      const sid = String(event.sessionID ?? event.session_id ?? "opencode");
      const { cwd, mainThread } = await sessionMeta(sid);
      const res = runHook({
        hook_event_name: "before",
        session_id: sid,
        cwd,
        model: models.get(sid) ?? "opencode",
        main_thread: mainThread,
        tool_name: event.tool ?? event.name,
        tool_input: event.input ?? event.args ?? {},
      });
      if (res.verdict && typeof res.verdict === "object" && "deny" in res.verdict) {
        throw new Error(res.verdict.deny);
      }
    });

    await ctx.tool.hook("execute.after", async (event: any) => {
      const sid = String(event.sessionID ?? event.session_id ?? "opencode");
      const { cwd, mainThread } = await sessionMeta(sid);
      const res = runHook({
        hook_event_name: "after",
        session_id: sid,
        cwd,
        model: models.get(sid) ?? "opencode",
        main_thread: mainThread,
        tool_name: event.tool ?? event.name,
        tool_input: event.input ?? event.args ?? {},
      });
      if (res.message) {
        const notes = [inboxNotes.get(sid), res.message].filter(Boolean).join("\n\n");
        inboxNotes.set(sid, notes);
      }
    });
  },
});
