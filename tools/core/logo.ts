import { bold, dim, fit, plain, width } from "./ui.ts";

const MASK = [
  "0000000000000016898654",
  "0000000000000168899994",
  "0000000000000358999950",
  "0000002466531148887300",
  "0000169867898410110000",
  "0001783147999971000000",
  "0007711799999997100000",
  "0048107999999999500000",
  "0075049999999999910000",
  "0183079999999999940000",
  "0282189999999999960000",
  "0182199999999999970000",
  "0086699999999999960000",
  "0069999999999999950000",
  "0049999999999999930000",
  "0049999999999999700000",
  "0049999999999999400000",
  "0069999999999997000000",
  "0299999999999992000000",
  "2899999999999930000000",
  "8999999999999400000000",
  "8999999999983000000000",
  "3899999999610000000000",
  "0157999862000000000000",
];
const COLS = MASK[0].length;
const ROWS = MASK.length / 2;
const LIT = 3;
const FRAMES = 26;
const FRAME_MS = 28;
const BODY = [[255, 210, 63], [255, 159, 28], [247, 96, 59]];
const LEAF = [[139, 195, 74], [76, 175, 80]];

const mix = (a: number[], b: number[], t: number) => a.map((value, i) => Math.round(value + (b[i] - value) * t));
const isLeaf = (x: number, y: number) => y <= 4 && x >= 13;

function color(x: number, y: number, front: number) {
  const t = y / (MASK.length - 1);
  const base = isLeaf(x, y) ? mix(LEAF[0], LEAF[1], x / COLS) : t < 0.5 ? mix(BODY[0], BODY[1], t * 2) : mix(BODY[1], BODY[2], t * 2 - 1);
  const edge = Math.min(1, (Number(MASK[y][x]) + 1) / 8);
  const glint = Math.max(0, 1 - Math.abs(x + y - front) / 3);
  return mix(base.map((value) => value * edge), [255, 255, 255], glint * 0.7).join(";");
}

function row(r: number, front: number) {
  let line = "";
  for (let x = 0; x < COLS; x++) {
    const [top, bottom] = [r * 2, r * 2 + 1].map((y) => Number(MASK[y][x]) >= LIT && x + y <= front);
    if (top && bottom) line += `\x1b[38;2;${color(x, r * 2, front)};48;2;${color(x, r * 2 + 1, front)}m▀\x1b[0m`;
    else if (top) line += `\x1b[38;2;${color(x, r * 2, front)}m▀\x1b[0m`;
    else if (bottom) line += `\x1b[38;2;${color(x, r * 2 + 1, front)}m▄\x1b[0m`;
    else line += " ";
  }
  return line;
}

export async function header(version: string) {
  const title = `mango-tools ${version}`;
  const tagline = "skills, rules and hooks for coding agents";
  if (plain || width() < COLS + 2) return console.log(`${title}: ${tagline}`);
  const room = width() - COLS - 4;
  const beside = room >= 20;
  const text: Record<number, string> = beside ? { 5: `${bold("mango-tools")} ${dim(version)}`, 6: dim(fit(tagline, room)), 7: dim(fit("github.com/fernando-pineda/mango-ade", room)) } : {};
  const draw = (front: number) => Array.from({ length: ROWS }, (_, r) => `\x1b[2K ${row(r, front)}${front >= COLS + MASK.length && text[r] ? `   ${text[r]}` : ""}`).join("\n");
  process.stdout.write("\x1b[?25l\n");
  for (let frame = 0; frame <= FRAMES; frame++) {
    const front = (frame / FRAMES) * (COLS + MASK.length + 8);
    process.stdout.write(`${frame ? `\x1b[${ROWS}A` : ""}${draw(front)}\n`);
    await Bun.sleep(FRAME_MS);
  }
  process.stdout.write("\x1b[?25h");
  console.log(beside ? "" : `\n ${bold("mango-tools")} ${dim(version)}\n ${dim(fit(tagline, width() - 2))}\n`);
}
