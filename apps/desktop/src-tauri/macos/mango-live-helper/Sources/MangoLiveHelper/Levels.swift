import AppKit
import Foundation

private typealias BrightnessSetter = @convention(c) (UInt32, Float) -> Int32

private let displayServices = "/System/Library/PrivateFrameworks/DisplayServices.framework/DisplayServices"

@MainActor
enum Levels {
    private static func level(_ percent: Int) -> Int { min(100, max(0, percent)) }

    static func setVolume(_ percent: Int) throws {
        let volume = level(percent)
        let script = NSAppleScript(source: "set volume output volume \(volume) output muted \(volume == 0)")
        var failure: NSDictionary?
        _ = script?.executeAndReturnError(&failure)
        if script == nil || failure != nil { throw HelperFailure.message("the volume could not be set") }
    }

    static func setBrightness(_ percent: Int) throws {
        guard let library = dlopen(displayServices, RTLD_NOW),
              let symbol = dlsym(library, "DisplayServicesSetBrightness")
        else { throw HelperFailure.message("this Mac does not let apps set the screen brightness") }
        let set = unsafeBitCast(symbol, to: BrightnessSetter.self)
        guard set(CGMainDisplayID(), Float(level(percent)) / 100) == 0 else {
            throw HelperFailure.message("this screen does not take a brightness level")
        }
    }
}