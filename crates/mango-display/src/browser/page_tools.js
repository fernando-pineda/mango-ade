async (context, name, input) => {
  if (!context || typeof context.getTools !== "function") return null;
  const tools = [...(await context.getTools())];
  if (name === null) {
    return tools.map((tool) => ({
      name: String(tool.name),
      description: String(tool.description ?? ""),
      input: JSON.stringify(tool.inputSchema ?? {}),
      read_only: Boolean(tool.annotations?.readOnlyHint),
    }));
  }
  const tool = tools.find((candidate) => candidate.name === name);
  if (!tool) throw new Error("this page has no tool " + JSON.stringify(name) + "; it has " + (tools.map((candidate) => candidate.name).join(", ") || "none"));
  const args = JSON.parse(input || "{}");
  let result;
  try {
    result = await context.executeTool(tool, args);
  } catch (error) {
    if (!String(error?.message ?? "").startsWith("Failed to parse input")) throw error;
    result = await context.executeTool(tool, JSON.stringify(args));
  }
  return [typeof result === "string" ? result : JSON.stringify(result ?? null)];
}
