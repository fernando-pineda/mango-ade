import Foundation
import os

enum VoiceLog {
    private static let logger = Logger(subsystem: "app.mango.live", category: "voice")

    static func note(_ message: String) {
        logger.log("mango-voice \(message, privacy: .public)")
    }

    static func seconds(_ samples: Int) -> String {
        String(format: "%.2f", Double(samples) / 16_000)
    }

    static func level(_ decibels: Float) -> String {
        String(format: "%.0f", decibels)
    }
}