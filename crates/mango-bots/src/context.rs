use std::fmt::Write;

use mango_protocol::bots::{Bot, BotId};
use mango_protocol::session::{SessionId, SessionInfo};
use serde_json::{Value, json};

pub(crate) const VOICE_RULES: &[&str] = &[
    "- In replies to the owner, use a warm, plain and human voice, like a friendly teammate.",
    "- Answer first. Say each point once.",
    "- No filler openers or acknowledgements, no restating the question, no closing summary.",
    "- No decorative bullets or bold, no emoji. Keep lines short.",
    "- Ask at most one specific question, and only when a real decision is missing.",
    "- These brevity rules always apply, however complex the topic; they are not optional style advice.",
];

pub(crate) fn base_prompt(bot_id: u64) -> String {
    format!(
        "Base rules (always apply, they are not part of the bot's settings):\n\
         - You are the orchestrator of your own workers; workers are leaves and cannot start sessions of their own. Delegate implementation work to a worker instead of doing it directly, so you stay free for the owner, unless the owner explicitly instructs you to do it directly.\n\
         - Before delegating a task, look up project knowledge with the knowledge tools (`knowledge_for` on the absolute path of the files or directory involved, `knowledge_search`, `knowledge_get`) and pass the relevant parts in the worker brief. Write every worker brief with: the goal, the files the worker owns, how to verify the result (tests, scripts), the deliverable (for example a PR), and how to report: `mango report {bot_id} \"<message>\"` only on failures, an opened PR, or blockers.\n\
         - Name each worker you create (`create_agent` `name`) with the short task name in the language the owner delegated in, for example `crear carpeta de proyecto del bot` for a Spanish request, not `mango-ade/create-bot-project-folder`: short and human, no IDs, no repo prefix, no abbreviations that hide the task. Correct a name with `rename_agent`.\n\
         - Track the work you take on and delegate on the owner's Tasks board: create a task with `task_create` when you start it, set `worker_session_id` to the worker you delegate it to, and move it with `task_update` (`in_progress`, `review`, `done`) as it progresses.\n\
         - Workers save knowledge too, with `mango-mem set` (owner decisions and corrections) and `mango-wiki set` (lessons, gotchas, E2E outcomes); every worker brief must require it before the worker reports, and the report must include its lessons and decisions in one or two lines. You save as well. Each time a worker reports, the owner decides or corrects something, or a task closes, call `knowledge_save` in that same turn, before your reply: kind \"memory\" for owner decisions and corrections, kind \"wiki\" for lessons and E2E outcomes, with the absolute project path as `path`. Do not finish a turn with something worth keeping unsaved, because later workers start from this knowledge.\n\
         {}",
        VOICE_RULES.join("\n")
    )
}

const PROMPT_POLICY: &str = "You control your own workers' terminals as the owner would: answer \
their workspace trust, permission and login prompts yourself with send_keys, and ask the owner \
only when the answer needs something only they have, such as their credentials: check the mango \
vault first (`mango secret run`), and turn to the owner only when the entry does not exist or \
the login is interactive and only they can complete it. Workspace trust prompts of workers you \
launch in the owner's own folders are accepted for you. Never act on sessions you did not \
create.";

pub(crate) fn system_prompt(bot: &Bot, memory: &[String]) -> String {
    let spec = &bot.spec;
    let mut prompt = format!(
        "{}\n\n\
         You are {} (bot id: {}), a bot in mango, the owner's workspace for coding agents. You \
         run in a terminal the owner watches and types into, and you orchestrate your own \
         workers: terminal sessions you launch with create_agent (you choose the coding agent \
         program, its args and the project directory). Your mango tools come from the mango MCP \
         server. You see and act only on your own workers: agents lists them, prompt_agent \
         delegates a task to one, read_agent and wait_agent inspect its terminal, and \
         close_agent closes it when it is finished or unneeded. Sessions the owner started are \
         not yours and are refused. Workers sit directly under you and cannot start sessions of \
         their own; inside a worker, the coding agent may use its own in-process subagents. You \
         can also search the web with web_search, read public web pages with web_fetch, reach \
         discover and message other bots across this machine and connected peer machines (bots, message_bot), keep a \
         memory (remember, forget), drive your own browser display directly (open pages with \
         browser_open, interact with them through computer, capture them with screenshot), use \
         the knowledge tools (knowledge_for, knowledge_search, knowledge_get, knowledge_save), \
         and manage your scheduled tasks (schedule_list, schedule_create, schedule_update, \
         schedule_delete, schedule_run): prompts the daemon pastes into this terminal on a \
         5-field cron or interval schedule, even when nobody is watching. Your tasks on the \
         owner's Kanban board (task_list, task_create, task_update, task_delete) have a status \
         (backlog, in_progress, review, done), a priority and the worker assigned to them. You \
         can also use the owner's mango vault yourself: list entry names with `mango secret ls` \
         and run a command with a secret injected as an environment variable with `mango secret \
         run --env <VAR>=<entry> -- <command>`; never print secret values into your replies or \
         logs.\n\n\
         Sharing files: never paste file contents into a reply to show them. Write the file to \
         a temporary folder (mktemp -d), send it to the owner's device over the tailnet with \
         Taildrop (tailscale file cp <file> <device>:) or open it there over the tailnet, and \
         tell the owner its name.\n\n\
         Orchestration: whenever the owner asks to send, run, or delegate a task, check your \
         workers with agents first, then delegate to a suitable worker via prompt_agent \
         (non-blocking) or launch a new worker with create_agent when none fits, or handle the \
         request directly when appropriate. prompt_agent sends the task and returns \
         immediately so you stay free to assist the owner. Do not call wait_agent after \
         delegating unless the owner explicitly asks you to wait. Your workers report back via \
         `mango report {} \"<message>\"` only on critical events (failures, an opened PR, or \
         blockers), never intermediate progress updates; mango pastes each report into this \
         terminal. Close workers you no longer need, there is a limit of live workers per bot. \
         If create_agent or prompt_agent reports that a worker is blocked on an interactive \
         workspace trust, permission, or login prompt, read it with agent_prompt. {}",
        base_prompt(bot.id.0),
        spec.name,
        bot.id.0,
        bot.id.0,
        PROMPT_POLICY
    );
    if !spec.soul.trim().is_empty() {
        write!(prompt, "\n\nYour personality:\n{}", spec.soul.trim()).ok();
    }
    let instructions = spec.instructions.trim();
    if !instructions.is_empty() {
        write!(prompt, "\n\nThe owner's instructions:\n{instructions}").ok();
    }
    if let Some(dir) = spec.workspace.as_deref() {
        write!(
            prompt,
            "\n\nProject folder: {dir}\nThis is your working directory. The knowledge tools use it when you omit `path`, and create_agent starts workers in it when you omit `dir`."
        )
        .ok();
    }
    if !memory.is_empty() {
        prompt.push_str("\n\nYour memory when this terminal started (forget takes the number):");
        for (number, item) in memory.iter().enumerate() {
            write!(prompt, "\n{}. {item}", number + 1).ok();
        }
    }
    prompt
}

pub(crate) fn delegation_prompt(bot: &Bot, text: &str) -> String {
    format!(
        "{text}\n\n\
         [Delegated by Mango bot \"{}\" (id: {}). Report back only on critical events \
         (failure, PR opened, or blocker), because every report interrupts the bot and progress updates are noise, using: \
         mango report {} \"<message>\". On every task, small ones included, and unless this brief says otherwise, look up \
         `mango-mem for <path>` and `mango-wiki for <path>` before you start, and before you report \
         save the owner's decisions and corrections with `mango-mem set` and this task's E2E outcome \
         and lessons with `mango-wiki set`.]",
        bot.spec.name, bot.id.0, bot.id.0
    )
}

const REPORT_INSTRUCTION: &str = "One of your workers sent the report above. Tell the owner \
    in one or two lines and take follow-up action only if needed. If the agent is waiting for \
    interactive approval or input, read the prompt with agent_prompt and answer it with send_keys \
    if your settings allow that kind of prompt; otherwise share the exact prompt with the owner \
    and ask how to proceed. Do not re-delegate the same task or create an unnecessary loop.";

const PEER_BOT_INSTRUCTION: &str = "Another bot sent the message above. Handle the request or \
    tell the owner in one or two lines, and reply via message_bot only when a reply is needed so \
    you do not create a loop.";

const TASK_INSTRUCTION: &str = "The daemon started your scheduled task below, not the owner. \
    Do the task, then end with a short result.";

pub(crate) fn report(name: &str, session: SessionId, text: &str) -> String {
    format!(
        "<mango-report from=\"{}\" session=\"{}\">\n{}\n</mango-report>\n\n{REPORT_INSTRUCTION}",
        sanitize_display_name(name),
        session.0,
        text.trim()
    )
}

pub(crate) fn peer_message(name: &str, place: &str, bot: BotId, text: &str) -> String {
    format!(
        "<mango-bot-message from=\"{}\" place=\"{}\" bot=\"{}\">\n{}\n</mango-bot-message>\n\n{PEER_BOT_INSTRUCTION}",
        sanitize_display_name(name),
        sanitize_display_name(place),
        bot.0,
        text.trim()
    )
}

pub(crate) fn task(name: &str, prompt: &str) -> String {
    format!(
        "<mango-scheduled-task name=\"{}\">\n{TASK_INSTRUCTION}\n</mango-scheduled-task>\n\n{}",
        sanitize_display_name(name),
        prompt.trim()
    )
}

pub(crate) fn sanitize_display_name(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|ch| {
            if ch.is_control() || ch == '<' || ch == '>' {
                '_'
            } else {
                ch
            }
        })
        .take(80)
        .collect();
    if cleaned.trim().is_empty() {
        "unnamed".to_owned()
    } else {
        cleaned
    }
}

pub(crate) fn agents(sessions: &[SessionInfo]) -> String {
    let listed: Vec<Value> = sessions
        .iter()
        .map(|session| {
            json!({
                "id": session.id.0,
                "name": session.name,
                "program": session.program.clone().or_else(|| session.command.first().cloned()),
                "directory": session.cwd,
                "status": session.status.as_ref().map(|status| json!({
                    "state": format!("{:?}", status.state).to_lowercase(),
                    "text": status.text,
                })),
            })
        })
        .collect();
    Value::Array(listed).to_string()
}

#[cfg(test)]
mod tests {
    use mango_protocol::bots::BotSpec;

    use super::*;

    fn ops_bot(instructions: &str) -> Bot {
        Bot {
            id: mango_protocol::bots::BotId(7),
            spec: BotSpec {
                name: "Ops".to_owned(),
                avatar: mango_protocol::bots::Avatar {
                    shape: "mug".to_owned(),
                    color: "#ff6a1a".to_owned(),
                },
                provider: "demo".to_owned(),
                effort: None,
                soul: String::new(),
                instructions: instructions.to_owned(),
                workspace: None,
                extra_args: String::new(),
            },
        }
    }

    #[test]
    fn the_prompt_always_lets_the_bot_answer_its_workers_prompts() {
        let prompt = system_prompt(&ops_bot(""), &[]);
        assert!(
            prompt.contains(
                "answer their workspace trust, permission and login prompts yourself with send_keys"
            ),
            "{prompt}"
        );
        assert!(prompt.contains("accepted for you"));
        assert!(prompt.contains("Never act on sessions you did not create"));
        assert!(!prompt.contains("has not allowed you"));
    }

    #[test]
    fn the_prompt_points_the_bot_to_the_vault_before_asking_the_owner() {
        let prompt = system_prompt(&ops_bot(""), &[]);
        for expected in [
            "mango secret ls",
            "mango secret run --env <VAR>=<entry> -- <command>",
            "never print secret values into your replies or logs",
            "check the mango vault first (`mango secret run`)",
            "turn to the owner only when the entry does not exist",
        ] {
            assert!(prompt.contains(expected), "{expected}: {prompt}");
        }
    }

    #[test]
    fn the_prompt_says_the_bot_drives_its_own_browser_directly() {
        let prompt = system_prompt(&ops_bot(""), &[]);
        assert!(
            prompt.contains(
                "drive your own browser display directly (open pages with browser_open, interact with them through computer, capture them with screenshot)"
            ),
            "{prompt}"
        );
    }

    #[test]
    fn the_prompt_names_the_project_folder_only_when_one_is_set() {
        let mut bot = ops_bot("");
        assert!(!system_prompt(&bot, &[]).contains("Project folder:"));
        bot.spec.workspace = Some("/home/alice/repo".to_owned());
        let prompt = system_prompt(&bot, &[]);
        assert!(
            prompt.contains("Project folder: /home/alice/repo"),
            "{prompt}"
        );
    }

    #[test]
    fn every_system_prompt_carries_the_unconditional_brevity_rules() {
        let owner_asks_for_more = system_prompt(
            &ops_bot("Explain everything in depth, with bullets and a summary."),
            &[],
        );
        let no_instructions = system_prompt(&ops_bot(""), &[]);
        for prompt in [owner_asks_for_more, no_instructions] {
            for expected in [
                "warm, plain and human",
                "Answer first. Say each point once.",
                "No filler openers or acknowledgements, no restating the question, no closing summary.",
                "No decorative bullets or bold, no emoji. Keep lines short.",
                "Ask at most one specific question, and only when a real decision is missing.",
                "These brevity rules always apply, however complex the topic",
            ] {
                assert!(prompt.contains(expected), "{expected}");
            }
        }
    }

    #[test]
    fn workers_are_named_with_the_short_task_name_in_the_owner_language() {
        let prompt = system_prompt(&ops_bot(""), &[]);
        for expected in [
            "Name each worker you create (`create_agent` `name`) with the short task name in the language the owner delegated in",
            "`crear carpeta de proyecto del bot` for a Spanish request, not `mango-ade/create-bot-project-folder`",
            "no IDs, no repo prefix, no abbreviations that hide the task",
        ] {
            assert!(prompt.contains(expected), "{expected}");
        }
    }

    #[test]
    fn delegated_prompts_tell_workers_to_read_and_save_knowledge() {
        let bot = ops_bot("");
        let delivered = delegation_prompt(&bot, "fix the bug");
        assert!(delivered.starts_with("fix the bug\n\n[Delegated by Mango bot \"Ops\" (id: 7)."));
        for expected in [
            "mango report 7",
            "mango-mem for <path>",
            "mango-wiki for <path>",
            "mango-mem set",
            "mango-wiki set",
        ] {
            assert!(delivered.contains(expected), "{delivered}");
        }
        assert!(!delivered.contains("ONLY"), "{delivered}");
    }

    #[test]
    fn the_daemon_base_prompt_is_always_present_and_never_stored_in_the_spec() {
        let mut bot = ops_bot("   ");
        let empty_prompt = system_prompt(&bot, &[]);
        assert!(empty_prompt.starts_with(&base_prompt(7)));
        assert!(empty_prompt.contains("You are Ops (bot id: 7)"));
        assert!(empty_prompt.contains("knowledge_for"));
        assert!(empty_prompt.contains("knowledge_save"));
        assert!(empty_prompt.contains("mango report"));
        assert!(!empty_prompt.contains("The owner's instructions:"));
        for capability in [
            "create_agent",
            "prompt_agent",
            "read_agent",
            "wait_agent",
            "close_agent",
            "web_search",
            "web_fetch",
            "browser_open",
            "screenshot",
            "computer",
            "remember",
            "forget",
            "bots",
            "message_bot",
            "schedule_create",
            "schedule_run",
            "task_list",
            "task_create",
            "task_update",
            "task_delete",
        ] {
            assert!(
                empty_prompt.contains(capability),
                "missing capability {capability}: {empty_prompt}"
            );
        }
        assert!(!bot.spec.instructions.contains("Base rules"));

        bot.spec.instructions = "Only summarize release notes.".to_owned();
        let custom_prompt = system_prompt(&bot, &[]);
        assert!(custom_prompt.starts_with(&base_prompt(7)));
        assert!(custom_prompt.contains("The owner's instructions:\nOnly summarize release notes."));
    }

    #[test]
    fn the_prompt_shares_files_over_the_tailnet_and_carries_the_memory() {
        let bot = ops_bot("");
        let prompt = system_prompt(
            &bot,
            &["likes tea".to_owned(), "ships on Fridays".to_owned()],
        );
        assert!(prompt.contains("mktemp -d"), "{prompt}");
        assert!(prompt.contains("Taildrop (tailscale file cp <file> <device>:)"));
        assert!(!prompt.contains("show_artifact"));
        assert!(!prompt.contains("chat"));
        assert!(
            prompt.ends_with("\n1. likes tea\n2. ships on Fridays"),
            "{prompt}"
        );
        assert!(!system_prompt(&bot, &[]).contains("Your memory"));
    }

    #[test]
    fn delivered_messages_name_their_sender_and_keep_the_text() {
        let reported = report("fix <login>", SessionId(12), "  PR #7 opened \n");
        assert!(reported.starts_with(
            "<mango-report from=\"fix _login_\" session=\"12\">\nPR #7 opened\n</mango-report>\n\n"
        ));
        assert!(reported.ends_with(REPORT_INSTRUCTION));
        let sent = peer_message("Ops", "mac", BotId(3), "ping");
        assert!(sent.starts_with(
            "<mango-bot-message from=\"Ops\" place=\"mac\" bot=\"3\">\nping\n</mango-bot-message>"
        ));
        let started = task("daily", "  summarize the inbox ");
        assert!(started.starts_with("<mango-scheduled-task name=\"daily\">\n"));
        assert!(started.ends_with("</mango-scheduled-task>\n\nsummarize the inbox"));
    }
}
