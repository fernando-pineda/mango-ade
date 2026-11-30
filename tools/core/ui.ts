const out = process.stdout;
export const plain = !out.isTTY || !!process.env.NO_COLOR;
export const width = () => out.columns ?? 80;

const paint = (code: string) => (text: string) => (plain ? text : `\x1b[${code}m${text}\x1b[0m`);
export const bold = paint("1");
export const dim = paint("2");
export const green = paint("38;2;139;195;74");
export const red = paint("38;2;247;96;59");
export const yellow = paint("38;2;255;210;63");
export const orange = paint("38;2;255;159;28");

export const MARK = { ok: green("✓"), warn: yellow("!"), fail: red("✗") };
export const step = (state: keyof typeof MARK, label: string, detail = "") => console.log(` ${MARK[state]} ${label}${detail ? dim(`  ${detail}`) : ""}`);
export const fit = (text: string, max: number) => (text.length > max ? `${text.slice(0, Math.max(0, max - 1))}…` : text);

export function wrap(text: string, max: number) {
  const lines: string[] = [];
  for (const word of text.split(" ")) {
    if (lines.length && `${lines.at(-1)} ${word}`.length <= max) lines[lines.length - 1] += ` ${word}`;
    else lines.push(word);
  }
  return lines;
}
