const ESC = "\x1b[";
const dim = (text: string) => `${ESC}2m${text}${ESC}0m`;
const bold = (text: string) => `${ESC}1m${text}${ESC}0m`;

export type Item = { name: string; description: string; checked: boolean; unavailable?: string };

export async function choose(title: string, items: Item[]): Promise<string[] | null> {
  const out = process.stdout;
  const input = process.stdin;
  let cursor = 0;
  let drawn = 0;
  const draw = () => {
    const fit = (line: string) => line.slice(0, (out.columns ?? 80) - 1);
    const lines = [
      bold(fit(title)),
      dim(fit("up/down move, space toggles, a all, enter confirms, q cancels")),
      ...items.map((item, i) => {
        const box = item.unavailable ? " - " : item.checked ? "[x]" : "[ ]";
        const line = fit(`${i === cursor ? ">" : " "} ${box} ${item.name.padEnd(24)}${item.unavailable ?? item.description}`);
        return item.unavailable ? dim(line) : i === cursor ? bold(line) : line;
      }),
    ];
    out.write(`${drawn ? `${ESC}${drawn}A` : ""}${lines.map((line) => `${ESC}2K${line}`).join("\n")}\n`);
    drawn = lines.length;
  };
  input.setRawMode(true);
  input.resume();
  draw();
  try {
    for await (const chunk of input) {
      const key = chunk.toString();
      if (key === "\r" || key === "\n") return items.filter((item) => item.checked && !item.unavailable).map((item) => item.name);
      if (key === "q" || key === "\x03" || key === "\x1b") return null;
      if (key === `${ESC}A` || key === "k") cursor = (cursor + items.length - 1) % items.length;
      if (key === `${ESC}B` || key === "j") cursor = (cursor + 1) % items.length;
      if (key === " " && !items[cursor].unavailable) items[cursor].checked = !items[cursor].checked;
      if (key === "a") {
        const all = items.every((item) => item.checked || item.unavailable);
        for (const item of items) item.checked = !all;
      }
      draw();
    }
    return null;
  } finally {
    input.setRawMode(false);
    input.pause();
  }
}
