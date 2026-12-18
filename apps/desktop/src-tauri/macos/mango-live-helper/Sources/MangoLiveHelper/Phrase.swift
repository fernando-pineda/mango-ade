import Foundation

enum Phrase {
    private static let dangling: Set<String> = [
        "y", "e", "o", "u", "pero", "que", "a", "al", "de", "del", "en", "con", "el", "la", "los", "las", "un", "una",
        "mi", "tu", "su", "and", "or", "but", "the", "an", "to", "of", "with", "for", "my", "your",
    ]

    static func complete(_ text: String) -> Bool {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let last = trimmed.last, last != "…", !trimmed.hasSuffix("...") else { return false }
        let words = SpeechFilter.normalized(trimmed).split(separator: " ")
        guard words.count > 1 else { return !words.isEmpty }
        return ".!?".contains(last) && !dangling.contains(String(words[words.count - 1]))
    }
}