const HEAD: &str = "<|im_start|>system\nYou control the computer. Answer only with actions.<|im_end|>\n<|im_start|>user\n";
const SAID: &str = "The person said:";
const ANSWER: &str = "<|im_end|>\n<|im_start|>assistant\n<think></think>";
const WRITER: &str = "You write text that is typed straight into the app the person has open. Reply with only that text, with no introduction, no explanation and no markdown. Use exactly what the person gave you and keep it short. Lists have one item per line. Emails start with the greeting and end with a short closing. Never invent names, times or facts; leave them out.";

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Piece {
    Text(String),
    Media(Vec<u8>),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Prompt(pub Vec<Piece>);

impl Prompt {
    pub fn text(&self) -> String {
        self.0
            .iter()
            .filter_map(|piece| match piece {
                Piece::Text(text) => Some(text.as_str()),
                Piece::Media(_) => None,
            })
            .collect()
    }
}

pub fn plain(words: &str) -> String {
    words.replace('<', "(").replace('|', "/")
}

pub fn from_list(list: &str, words: &str) -> Prompt {
    Prompt(vec![Piece::Text(format!(
        "{HEAD}On screen:\n{}\n\n{SAID} {}{ANSWER}",
        list.replace('<', "("),
        plain(words)
    ))])
}

pub fn from_picture(picture: Vec<u8>, words: &str) -> Prompt {
    Prompt(vec![
        Piece::Text(HEAD.to_owned()),
        Piece::Media(picture),
        Piece::Text(format!("\n{SAID} {}{ANSWER}", plain(words))),
    ])
}

pub fn writer(words: &str) -> Prompt {
    Prompt(vec![Piece::Text(format!(
        "<|im_start|>system\n{WRITER}<|im_end|>\n<|im_start|>user\n{}{ANSWER}",
        plain(words)
    ))])
}

pub fn question(picture: Vec<u8>, words: &str) -> Prompt {
    Prompt(vec![
        Piece::Text("<|im_start|>user\n".to_owned()),
        Piece::Media(picture),
        Piece::Text(format!("\n{}{ANSWER}", plain(words))),
    ])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_list_prompt_matches_the_training_format() {
        let prompt = from_list("001 button Save\n002 field <Search>", "save <it>");
        assert_eq!(
            prompt.text(),
            "<|im_start|>system\nYou control the computer. Answer only with actions.<|im_end|>\n<|im_start|>user\nOn screen:\n001 button Save\n002 field (Search>\n\nThe person said: save (it><|im_end|>\n<|im_start|>assistant\n<think></think>"
        );
    }

    #[test]
    fn pictures_sit_between_the_head_and_the_words() {
        let Prompt(pieces) = from_picture(vec![1, 2], "click the green circle");
        assert_eq!(pieces.len(), 3);
        assert_eq!(pieces[1], Piece::Media(vec![1, 2]));
        assert!(
            matches!(&pieces[2], Piece::Text(text) if text.starts_with("\nThe person said: click the green circle"))
        );
    }
}
