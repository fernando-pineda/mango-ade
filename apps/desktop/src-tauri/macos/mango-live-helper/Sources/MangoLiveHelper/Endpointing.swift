import Foundation

struct Hearing: Equatable {
    let covered: Int
    let text: String
    let sure: Bool

    func pauseMs(after spoken: Int) -> Int {
        (covered - spoken) / 16
    }
}

enum Endpoint: Equatable {
    case listen
    case transcribe
    case finish(String)
}

struct Endpointing {
    let silenceMs: Int
    var closingMs = 250
    var patienceMs = 1500

    func decide(silenceMs silence: Int, spoken: Int, hearing: Hearing?, busy: Bool) -> Endpoint {
        guard silence >= closingMs else { return .listen }
        guard let hearing, hearing.pauseMs(after: spoken) >= closingMs / 2 else { return busy ? .listen : .transcribe }
        guard silence >= silenceMs else { return .listen }
        let settled = hearing.pauseMs(after: spoken) >= silenceMs
        if Phrase.complete(hearing.text), hearing.sure || settled { return .finish(hearing.text) }
        guard settled else { return busy ? .listen : .transcribe }
        let wait = hearing.text.isEmpty ? silenceMs : max(patienceMs, silenceMs)
        return silence >= wait ? .finish(hearing.text) : .listen
    }
}