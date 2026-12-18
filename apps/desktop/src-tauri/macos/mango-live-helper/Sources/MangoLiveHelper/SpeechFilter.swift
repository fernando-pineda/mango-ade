import Foundation

enum SpeechFilter {
    private static let hallucinations: Set<String> = [
        "gracias", "muchas gracias", "gracias por ver", "gracias por ver el video", "gracias por su atencion",
        "subtitulos realizados por la comunidad de amaraorg", "subtitulos por la comunidad de amaraorg",
        "subtitulado por la comunidad de amaraorg", "suscribete", "suscribete al canal", "hasta la proxima",
        "musica", "aplausos", "risas", "silencio", "thank you", "thanks", "thank you for watching",
        "thanks for watching", "you", "bye", "music", "applause", "silence", "subtitles by the amaraorg community",
    ]

    private static let fillers: Set<String> = ["eh", "em", "mm", "mmm", "hmm", "um", "uh", "ah", "oh", "ok", "okay", "este", "pues", "bueno", "so"]

    private static let connectives: Set<String> = ["y", "e", "o", "u", "pero", "que", "luego", "entonces", "and", "or", "but", "then"]

    static func normalized(_ text: String) -> String {
        let folded = text.folding(options: [.diacriticInsensitive, .caseInsensitive], locale: nil)
        let kept = folded.unicodeScalars.filter { CharacterSet.alphanumerics.contains($0) || $0 == " " }
        return String(String.UnicodeScalarView(kept)).split(separator: " ").joined(separator: " ")
    }

    static func clean(_ text: String) -> String {
        let stripped = text
            .replacingOccurrences(of: "\\[[^\\]]*\\]|\\([^)]*\\)|\\*[^*]*\\*|♪", with: " ", options: .regularExpression)
            .split(whereSeparator: \.isWhitespace)
            .joined(separator: " ")
        let words = normalized(stripped).split(separator: " ").map(String.init)
        guard !words.isEmpty,
              !hallucinations.contains(words.joined(separator: " ")),
              !words.allSatisfy({ fillers.contains($0) || connectives.contains($0) })
        else { return "" }
        return deduplicated(stripped)
    }

    private static func deduplicated(_ text: String) -> String {
        let words = text.split(separator: " ")
        for size in stride(from: words.count / 2, through: 2, by: -1) where words.count % size == 0 {
            let chunk = words.prefix(size).joined(separator: " ")
            let chunks = stride(from: 0, to: words.count, by: size).map { words[$0..<$0 + size].joined(separator: " ") }
            if chunks.allSatisfy({ normalized($0) == normalized(chunk) }) { return chunk }
        }
        return text
    }
}

struct NoiseFloor {
    private(set) var db: Float = -60

    mutating func observe(_ level: Float) {
        db = level < db ? level : db + (level - db) * 0.02
    }

    func threshold(minimum: Float) -> Float {
        max(minimum, db + 12)
    }
}
