import AppKit
import ApplicationServices
import AVFoundation
import Foundation
import Speech

enum Permissions {
    static func status() -> JSON {
        let microphone: String = switch AVCaptureDevice.authorizationStatus(for: .audio) {
        case .authorized: "granted"
        case .denied, .restricted: "denied"
        default: "not_determined"
        }
        let speech: String = switch SFSpeechRecognizer.authorizationStatus() {
        case .authorized: "granted"
        case .denied, .restricted: "denied"
        default: "not_determined"
        }
        return [
            "screenRecording": CGPreflightScreenCaptureAccess() ? "granted" : "denied",
            "accessibility": AXIsProcessTrusted() ? "granted" : "denied",
            "microphone": microphone,
            "speechRecognition": speech,
        ]
    }

    static func request(_ kind: String) async {
        switch kind {
        case "screen_recording":
            _ = CGRequestScreenCaptureAccess()
        case "accessibility":
            let prompt = kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String
            _ = AXIsProcessTrustedWithOptions([prompt: true] as CFDictionary)
        case "microphone":
            _ = await AVCaptureDevice.requestAccess(for: .audio)
        case "speech_recognition":
            await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
                SFSpeechRecognizer.requestAuthorization { _ in continuation.resume() }
            }
        default:
            break
        }
    }

    static func openSettings(_ kind: String) {
        let anchor = switch kind {
        case "screen_recording": "Privacy_ScreenCapture"
        case "accessibility": "Privacy_Accessibility"
        case "microphone": "Privacy_Microphone"
        default: "Privacy_SpeechRecognition"
        }
        if let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?\(anchor)") {
            NSWorkspace.shared.open(url)
        }
    }
}
