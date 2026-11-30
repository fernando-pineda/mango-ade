import { bold, dim, fit, green, orange, width, wrap } from "./ui.ts";

export type Item = { name: string; description: string; checked: boolean; unavailable?: string };

export async function choose(title: string, items: Item[]): Promise<string[] | null> {
  const out = process.stdout;
  const input = process.stdin;
  let cursor = 0;
  let drawn = 0;
  const clear = () => out.write(drawn ? `\x1b[${drawn}A\x1b[0J` : "");
  const draw = () => {
    const room = width() - 8;
    const lines = [
      ` ${bold(title)}`,
      ...items.flatMap((item, i) => {
        const box = item.unavailable ? dim("◌") : item.checked ? green("◉") : dim("◯");
        const name = item.unavailable ? dim(item.name) : i === cursor ? bold(orange(item.name)) : item.name;
        return [` ${i === cursor ? orange("❯") : " "} ${box} ${name}`, `     ${dim(fit(item.unavailable ?? item.description, room))}`];
      }),
      "",
      ` ${dim(fit("↑↓ move   space select   a all   enter confirm   q cancel", width() - 2))}`,
    ];
    clear();
    out.write(`${lines.join("\n")}\n`);
    drawn = lines.length;
  };
  input.setRawMode(true);
  input.resume();
  out.write("\x1b[?25l");
  draw();
  try {
    for await (const chunk of input) {
      const key = chunk.toString();
      if (key === "\r" || key === "\n") {
        const chosen = items.filter((item) => item.checked && !item.unavailable).map((item) => item.name);
        clear();
        console.log(wrap(chosen.join(", ") || "none", width() - 12).map((line, i) => ` ${i ? " " : green("◆")} ${i ? "       " : bold("Tools  ")}${line}`).join("\n"));
        return chosen;
      }
      if (key === "q" || key === "\x03" || key === "\x1b") {
        clear();
        return null;
      }
      if (key === "\x1b[A" || key === "k") cursor = (cursor + items.length - 1) % items.length;
      if (key === "\x1b[B" || key === "j") cursor = (cursor + 1) % items.length;
      if (key === " " && !items[cursor].unavailable) items[cursor].checked = !items[cursor].checked;
      if (key === "a") {
        const all = items.every((item) => item.checked || item.unavailable);
        for (const item of items) item.checked = !all;
      }
      draw();
    }
    return null;
  } finally {
    out.write("\x1b[?25h");
    input.setRawMode(false);
    input.pause();
  }
}
