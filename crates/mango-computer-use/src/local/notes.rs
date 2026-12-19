use super::prompt::MAX_NOTES;
use super::screen::tidy;

const MAX_NOTE: usize = 100;

pub trait Notebook: Send + Sync + 'static {
    fn notes(&self) -> Vec<String>;
    fn keep(&self, notes: Vec<String>);
}

fn name(note: &str) -> String {
    let name = note.split_once(':').map_or(note, |(name, _)| name);
    tidy(name, MAX_NOTE).to_lowercase()
}

fn part_of(wanted: &str, known: &str) -> bool {
    known.contains(wanted) || wanted.contains(known)
}

pub fn remembered(notes: &[String], note: &str) -> Vec<String> {
    let note = tidy(note, MAX_NOTE);
    if note.is_empty() {
        return notes.to_vec();
    }
    let mut kept: Vec<String> = notes
        .iter()
        .filter(|known| name(known) != name(&note))
        .cloned()
        .collect();
    kept.push(note);
    let extra = kept.len().saturating_sub(MAX_NOTES);
    kept.split_off(extra)
}

pub fn forgotten(notes: &[String], words: &str) -> Vec<String> {
    let wanted = name(words);
    if wanted.is_empty() {
        return notes.to_vec();
    }
    let exact = notes.iter().any(|known| name(known) == wanted);
    let close: Vec<&String> = notes
        .iter()
        .filter(|known| part_of(&wanted, &name(known)))
        .collect();
    notes
        .iter()
        .filter(|known| match (exact, close.as_slice()) {
            (true, _) => name(known) != wanted,
            (false, [only]) => known != only,
            _ => true,
        })
        .cloned()
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn notes(items: &[&str]) -> Vec<String> {
        items.iter().map(|item| (*item).to_owned()).collect()
    }

    #[test]
    fn a_new_note_replaces_the_one_with_the_same_name() {
        let known = notes(&["mi novia: Ingrid Cruz", "mi música: Spotify"]);
        assert_eq!(
            remembered(&known, " Mi  novia: Fatima Ortiz "),
            notes(&["mi música: Spotify", "Mi novia: Fatima Ortiz"])
        );
        assert_eq!(remembered(&known, "  "), known);
    }

    #[test]
    fn the_notebook_keeps_only_the_newest_notes() {
        let many: Vec<String> = (0..MAX_NOTES)
            .map(|index| format!("nota {index}: x"))
            .collect();
        let kept = remembered(&many, "mi jefe: Ana");
        assert_eq!(kept.len(), MAX_NOTES);
        assert_eq!(kept.first().map(String::as_str), Some("nota 1: x"));
        assert_eq!(kept.last().map(String::as_str), Some("mi jefe: Ana"));
    }

    #[test]
    fn notes_are_forgotten_by_name() {
        let known = notes(&[
            "el plomero: Yuki Okafor",
            "mi hermana: Camila",
            "mi hermano: Luis",
        ]);
        assert_eq!(
            forgotten(&known, "El plomero"),
            notes(&["mi hermana: Camila", "mi hermano: Luis"])
        );
        assert_eq!(
            forgotten(&known, "plomero"),
            notes(&["mi hermana: Camila", "mi hermano: Luis"])
        );
        assert_eq!(forgotten(&known, "mi herman"), known);
        assert_eq!(forgotten(&known, "el contador"), known);
        assert_eq!(forgotten(&known, ""), known);
    }
}
