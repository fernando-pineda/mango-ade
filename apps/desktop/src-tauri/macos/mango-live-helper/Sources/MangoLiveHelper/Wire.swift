import Foundation

typealias JSON = [String: Any]

enum HelperFailure: Error {
    case message(String)
    case permission(String)
    case stale(Int)

    var wire: String {
        switch self {
        case .message(let text): return text
        case .permission(let kind): return "permission:\(kind)"
        case .stale(let id): return "stale:\(id)"
        }
    }
}

final class Wire {
    static let shared = Wire()
    private let lock = NSLock()
    private let output = FileHandle.standardOutput

    func send(_ object: JSON) {
        guard JSONSerialization.isValidJSONObject(object),
              var data = try? JSONSerialization.data(withJSONObject: object, options: [])
        else { return }
        data.append(0x0A)
        lock.lock()
        output.write(data)
        lock.unlock()
    }

    func reply(_ id: Int, _ result: Any?) {
        send(["id": id, "ok": true, "result": result ?? NSNull()])
    }

    func fail(_ id: Int, _ error: Error) {
        let text = (error as? HelperFailure)?.wire ?? error.localizedDescription
        send(["id": id, "ok": false, "error": text])
    }

    func event(_ name: String, _ fields: JSON = [:]) {
        var object = fields
        object["event"] = name
        send(object)
    }
}

extension Dictionary where Key == String, Value == Any {
    func string(_ key: String) -> String? { self[key] as? String }
    func double(_ key: String) -> Double? { (self[key] as? NSNumber)?.doubleValue }
    func int(_ key: String) -> Int? { (self[key] as? NSNumber)?.intValue }
    func bool(_ key: String) -> Bool? { (self[key] as? NSNumber)?.boolValue }
    func object(_ key: String) -> JSON? { self[key] as? JSON }
    func strings(_ key: String) -> [String] { (self[key] as? [Any])?.compactMap { $0 as? String } ?? [] }

    func point(_ key: String) -> CGPoint? {
        guard let point = object(key), let x = point.double("x"), let y = point.double("y") else { return nil }
        return CGPoint(x: x, y: y)
    }

    func rect(_ key: String) -> CGRect? {
        guard let rect = object(key), let x = rect.double("x"), let y = rect.double("y"),
              let w = rect.double("w"), let h = rect.double("h") else { return nil }
        return CGRect(x: x, y: y, width: w, height: h)
    }
}

func wirePoint(_ point: CGPoint) -> JSON { ["x": Double(point.x), "y": Double(point.y)] }

func wireRect(_ rect: CGRect) -> JSON {
    ["x": Double(rect.origin.x), "y": Double(rect.origin.y), "w": Double(rect.width), "h": Double(rect.height)]
}
