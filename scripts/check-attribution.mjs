#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const TOOLS =
  "claude|anthropic|mistral|vibe|codex|openai|chatgpt|gpt\\w*|gemini|copilot|cursor|devin|glm|deepseek";
const PREFIX = "[\\s>*_\\-]*";
const TRAILER = new RegExp(
  `^${PREFIX}(?:co-authored-by|signed-off-by)\\s*:.*(?:\\b(?:${TOOLS})\\b|noreply@anthropic\\.com|vibe@mistral\\.ai)`,
  "i",
);
const GENERATED = /^[\s>*_\-\p{Extended_Pictographic}\uFE0F]*generated with\b/iu;

export function findAttribution(text) {
  return text
    .split(/\r?\n/)
    .filter((line) => TRAILER.test(line) || GENERATED.test(line))
    .map((line) => line.trim());
}

export function scan(sources) {
  return sources.flatMap(({ label, text }) =>
    findAttribution(text).map((line) => `${label}: ${line}`),
  );
}

function commits(range) {
  const out = execFileSync("git", ["log", "--format=%H%x00%B%x00", range], {
    encoding: "utf8",
  });
  const parts = out.split("\0");
  const list = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    list.push({ label: `commit ${parts[i].trim()}`, text: parts[i + 1] });
  }
  return list;
}

function main() {
  const range = process.argv[2];
  if (!range) {
    console.error("usage: check-attribution.mjs <git-range>");
    process.exit(2);
  }
  const sources = [
    ...commits(range),
    { label: "PR title", text: process.env.PR_TITLE ?? "" },
    { label: "PR body", text: process.env.PR_BODY ?? "" },
  ];
  const found = scan(sources);
  if (found.length) {
    console.error("AI or tool attribution found:");
    for (const entry of found) console.error(`  ${entry}`);
    process.exit(1);
  }
  console.log("No AI or tool attribution found.");
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) main();
