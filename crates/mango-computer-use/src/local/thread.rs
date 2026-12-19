use super::prompt::MAX_EARLIER;
use crate::engine::STEER_MARK;

const USER_LINE: &str = "user: ";

pub fn said_before(history: &[String], goal: &str) -> Vec<String> {
    let now: Vec<&str> = goal.split(STEER_MARK).map(str::trim).collect();
    let mut said: Vec<String> = Vec::new();
    let words = history
        .iter()
        .filter_map(|line| line.strip_prefix(USER_LINE))
        .map(str::trim)
        .filter(|words| !words.is_empty() && !now.contains(words));
    for words in words {
        if said.last().map(String::as_str) != Some(words) {
            said.push(words.to_owned());
        }
    }
    said.split_off(said.len().saturating_sub(MAX_EARLIER))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn thread(lines: &[&str]) -> Vec<String> {
        lines.iter().map(|line| (*line).to_owned()).collect()
    }

    #[test]
    fn only_what_the_person_said_before_is_kept_oldest_first() {
        let history = thread(&[
            "user: abre YouTube",
            "you: open_app YouTube",
            "you told the user: Abriendo YouTube",
            "you: done, told the user \"Abriendo YouTube\"",
            "you: replied with no actions; reply done with the answer if the goal is reached, otherwise the next actions",
            "[NO_CHANGE] nothing on screen or in the element list changed after: click 3. Do not repeat it.",
            "you: stopped there because the user spoke again",
            "user dismissed annotation 4",
            "user: pon el volumen al máximo",
            "user: busca I want to break free de Queen",
        ]);
        assert_eq!(
            said_before(&history, "busca I want to break free de Queen"),
            ["abre YouTube", "pon el volumen al máximo"]
        );
    }

    #[test]
    fn the_current_request_and_its_steering_words_are_not_repeated() {
        let goal = format!("abre Spotify{STEER_MARK}no, mejor Music");
        let history = thread(&[
            "user: pausa",
            "user: pausa",
            "user: abre Spotify",
            "user:   ",
        ]);
        assert_eq!(said_before(&history, &goal), ["pausa"]);
    }

    #[test]
    fn only_the_most_recent_requests_are_kept() {
        let history = thread(&["user: uno", "user: dos", "user: tres", "user: cuatro"]);
        assert_eq!(said_before(&history, "cinco"), ["tres", "cuatro"]);
        assert!(said_before(&[], "cinco").is_empty());
    }
}
