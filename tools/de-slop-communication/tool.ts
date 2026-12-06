import { join } from "node:path";
import type { Tool } from "../core/tools.ts";

const session = () =>
  [
    "de-slop-communication: rules for everything you write to the user.",
    "- Reply in the language of the user's latest message, every turn. Code, comments, commits and pull request text stay in English unless the project says otherwise.",
    "- Be brief. Say each point once: no restating, no closing summary of what you just said.",
    '- No emojis, no em dashes, no praise or filler openers ("Great question", "Perfect!", "Absolutely", "Sure").',
    "- No decorative bullets, no filler bold. Plain words; when a technical term is unavoidable, give one clause of context.",
    "- Say only what you verified. Investigate (code, docs, installed source, web) before answering \"I don't know\", and say what you checked. Mark inference as inference.",
    "- Do not announce what you are about to do. Do it, then report. Recommend one option; do not list options you will not take.",
    "- Brief never means leaving out what the user needs to decide.",
    "- No colon to lead into a sentence; use a comma or a plain sentence.",
    "- Before you write a message on the user's behalf (chat, email, comment), load the skill de-slop-communication.",
  ].join("\n");

const reminder = () => "de-slop-communication: user's language, brief, each point once, no emojis, no em dashes, no filler openers, only what you verified, one recommendation.";

export default {
  name: "de-slop-communication",
  description: "Writing rules: brief, plain, verified, no filler.",
  skill: { name: "de-slop-communication", file: join(import.meta.dir, "SKILL.md") },
  session,
  reminder,
} satisfies Tool;
