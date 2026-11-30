// Banner frames made with ascii.rest by @bas3line (https://github.com/bas3line/ascii), MIT licensed.
import { join } from "node:path";

const WIDTH = 113;

export async function splash() {
  const out = process.stdout;
  if (!out.isTTY || process.env.NO_COLOR || (out.columns ?? 0) < WIDTH) return console.log("mango-tools: skills, rules and hooks for coding agents");
  const packed = await Bun.file(join(import.meta.dir, "splash.bin")).bytes();
  const frames: [number, string][] = JSON.parse(new TextDecoder().decode(Bun.gunzipSync(packed)));
  for (const [wait, text] of frames) {
    await Bun.sleep(wait);
    out.write(text);
  }
}
