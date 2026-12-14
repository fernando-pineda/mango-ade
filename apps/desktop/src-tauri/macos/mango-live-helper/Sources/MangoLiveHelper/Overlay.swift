import AppKit
import QuartzCore

private let accent = NSColor(srgbRed: 1.0, green: 0.55, blue: 0.1, alpha: 1)

func color(_ hex: String?, _ fallback: NSColor) -> NSColor {
    guard var text = hex?.trimmingCharacters(in: .whitespaces), text.hasPrefix("#") else { return fallback }
    text.removeFirst()
    guard text.count == 6 || text.count == 8, let value = UInt64(text, radix: 16) else { return fallback }
    let hasAlpha = text.count == 8
    let r = CGFloat((value >> (hasAlpha ? 24 : 16)) & 0xFF) / 255
    let g = CGFloat((value >> (hasAlpha ? 16 : 8)) & 0xFF) / 255
    let b = CGFloat((value >> (hasAlpha ? 8 : 0)) & 0xFF) / 255
    let a = hasAlpha ? CGFloat(value & 0xFF) / 255 : 1
    return NSColor(srgbRed: r, green: g, blue: b, alpha: a)
}

final class OverlayView: NSView {
    override var isFlipped: Bool { true }
    var onMouseDown: ((CGPoint) -> Void)?

    override func mouseDown(with event: NSEvent) {
        onMouseDown?(convert(event.locationInWindow, from: nil))
    }
}

struct Mark {
    let layer: CALayer
    let close: CALayer
    let rect: CGRect
    let closeRect: CGRect
}

final class Overlay {
    private var panels: [(NSPanel, OverlayView, CGRect)] = []
    private var cursor: CALayer?
    private var hud: CATextLayer?
    private var marks: [Int: Mark] = [:]
    private var hovered: Int?
    private var monitors: [Any] = []

    private func ensurePanels() {
        guard panels.isEmpty, let primary = NSScreen.screens.first else { return }
        let primaryTop = primary.frame.maxY
        for screen in NSScreen.screens {
            let panel = NSPanel(
                contentRect: screen.frame, styleMask: [.borderless, .nonactivatingPanel],
                backing: .buffered, defer: false
            )
            panel.level = .screenSaver
            panel.isOpaque = false
            panel.backgroundColor = .clear
            panel.hasShadow = false
            panel.ignoresMouseEvents = true
            panel.acceptsMouseMovedEvents = true
            panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
            panel.sharingType = .none
            panel.hidesOnDeactivate = false
            let view = OverlayView(frame: NSRect(origin: .zero, size: screen.frame.size))
            view.wantsLayer = true
            view.onMouseDown = { [weak self] point in self?.click(at: point, on: view) }
            panel.contentView = view
            panel.orderFrontRegardless()
            let global = CGRect(
                x: screen.frame.minX, y: primaryTop - screen.frame.maxY,
                width: screen.frame.width, height: screen.frame.height
            )
            panels.append((panel, view, global))
        }
        let handler: (NSEvent) -> Void = { [weak self] _ in self?.trackHover() }
        if let global = NSEvent.addGlobalMonitorForEvents(matching: [.mouseMoved], handler: handler) {
            monitors.append(global)
        }
        if let local = NSEvent.addLocalMonitorForEvents(matching: [.mouseMoved], handler: { event in
            handler(event)
            return event
        }) {
            monitors.append(local)
        }
    }

    private func panel(for point: CGPoint) -> (NSPanel, OverlayView, CGRect)? {
        panels.first { $0.2.contains(point) } ?? panels.first
    }

    private func local(_ point: CGPoint, _ frame: CGRect) -> CGPoint {
        CGPoint(x: point.x - frame.minX, y: point.y - frame.minY)
    }

    private func globalMouse() -> CGPoint {
        let mouse = NSEvent.mouseLocation
        let top = NSScreen.screens.first?.frame.maxY ?? 0
        return CGPoint(x: mouse.x, y: top - mouse.y)
    }

    func apply(_ command: JSON) {
        let op = command.string("op") ?? ""
        if op == "hide" {
            panels.forEach { $0.0.orderOut(nil) }
            return
        }
        ensurePanels()
        switch op {
        case "cursor":
            if let at = command.point("at") { moveCursor(to: at, glideMs: command.int("glide_ms") ?? 0) }
        case "ripple":
            if let at = command.point("at") { ripple(at: at) }
        case "annotate":
            if let rect = command.rect("rect"), let id = command.int("id") { annotate(id: id, rect: rect, command: command) }
        case "dismiss":
            if let id = command.int("id") { remove(id) }
        case "clear":
            Array(marks.keys).forEach(remove)
            cursor?.removeFromSuperlayer()
            cursor = nil
        case "hud":
            showHud(command.string("state") ?? "", detail: command.string("detail"))
        default:
            break
        }
    }

    private func moveCursor(to point: CGPoint, glideMs: Int) {
        guard let entry = panel(for: point), let root = entry.1.layer else { return }
        let target = local(point, entry.2)
        let layer: CALayer
        if let cursor, cursor.superlayer === root {
            layer = cursor
        } else {
            cursor?.removeFromSuperlayer()
            let shape = CAShapeLayer()
            let path = CGMutablePath()
            path.move(to: .zero)
            path.addLine(to: CGPoint(x: 0, y: 22))
            path.addLine(to: CGPoint(x: 6, y: 16))
            path.addLine(to: CGPoint(x: 11, y: 26))
            path.addLine(to: CGPoint(x: 15, y: 24))
            path.addLine(to: CGPoint(x: 10, y: 15))
            path.addLine(to: CGPoint(x: 18, y: 15))
            path.closeSubpath()
            shape.path = path
            shape.fillColor = accent.cgColor
            shape.strokeColor = NSColor.white.cgColor
            shape.lineWidth = 1.5
            shape.shadowOpacity = 0.35
            shape.shadowRadius = 3
            shape.bounds = CGRect(x: 0, y: 0, width: 20, height: 28)
            shape.anchorPoint = .zero
            shape.position = target
            root.addSublayer(shape)
            cursor = shape
            return
        }
        CATransaction.begin()
        CATransaction.setAnimationDuration(Double(glideMs) / 1000)
        CATransaction.setAnimationTimingFunction(CAMediaTimingFunction(name: .easeInEaseOut))
        if glideMs == 0 { CATransaction.setDisableActions(true) }
        layer.position = target
        CATransaction.commit()
    }

    private func ripple(at point: CGPoint) {
        guard let entry = panel(for: point), let root = entry.1.layer else { return }
        let ring = CAShapeLayer()
        ring.path = CGPath(ellipseIn: CGRect(x: -14, y: -14, width: 28, height: 28), transform: nil)
        ring.fillColor = accent.withAlphaComponent(0.18).cgColor
        ring.strokeColor = accent.cgColor
        ring.lineWidth = 2
        ring.position = local(point, entry.2)
        root.addSublayer(ring)
        let scale = CABasicAnimation(keyPath: "transform.scale")
        scale.fromValue = 0.4
        scale.toValue = 1.8
        let fade = CABasicAnimation(keyPath: "opacity")
        fade.fromValue = 1
        fade.toValue = 0
        let group = CAAnimationGroup()
        group.animations = [scale, fade]
        group.duration = 0.45
        group.isRemovedOnCompletion = false
        group.fillMode = .forwards
        ring.add(group, forKey: "ripple")
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { ring.removeFromSuperlayer() }
    }

    private func annotate(id: Int, rect: CGRect, command: JSON) {
        remove(id)
        guard let entry = panel(for: CGPoint(x: rect.midX, y: rect.midY)), let root = entry.1.layer else { return }
        let view = entry.1
        let frame = entry.2
        let box = CGRect(origin: local(rect.origin, frame), size: rect.size)
        let kind = command.string("kind") ?? "box"
        let stroke = color(command.string("color"), accent)
        let textColor = color(command.string("text_color"), .white)
        let background = color(command.string("background"), NSColor.black.withAlphaComponent(0.78))
        let container = CALayer()
        container.frame = root.bounds
        let label = command.string("label")
        var hit = box.insetBy(dx: -6, dy: -6)
        switch kind {
        case "circle", "box":
            let shape = CAShapeLayer()
            let outline = box.insetBy(dx: -6, dy: -6)
            shape.path = kind == "circle"
                ? CGPath(ellipseIn: outline, transform: nil)
                : CGPath(roundedRect: outline, cornerWidth: 8, cornerHeight: 8, transform: nil)
            shape.fillColor = stroke.withAlphaComponent(0.08).cgColor
            shape.strokeColor = stroke.cgColor
            shape.lineWidth = 3
            container.addSublayer(shape)
        case "arrow":
            let shape = CAShapeLayer()
            let tip = CGPoint(x: box.minX - 4, y: box.midY)
            let tail = CGPoint(x: tip.x - 90, y: tip.y - 60)
            let path = CGMutablePath()
            path.move(to: tail)
            path.addLine(to: tip)
            let angle = atan2(tip.y - tail.y, tip.x - tail.x)
            for side in [-0.5, 0.5] {
                path.move(to: tip)
                path.addLine(to: CGPoint(x: tip.x - 16 * cos(angle + side), y: tip.y - 16 * sin(angle + side)))
            }
            shape.path = path
            shape.strokeColor = stroke.cgColor
            shape.lineWidth = 4
            shape.lineCap = .round
            shape.fillColor = nil
            container.addSublayer(shape)
            hit = hit.union(CGRect(x: tail.x - 10, y: tail.y - 10, width: 20, height: 20))
        default:
            break
        }
        if let label, !label.isEmpty {
            let text = CATextLayer()
            let note = kind == "note" || kind == "scoreboard"
            let font = NSFont.systemFont(ofSize: kind == "scoreboard" ? 22 : 14, weight: note ? .semibold : .medium)
            let size = (label as NSString).boundingRect(
                with: CGSize(width: 320, height: 400), options: [.usesLineFragmentOrigin],
                attributes: [.font: font]
            ).size
            let origin = note || kind == "callout"
                ? CGPoint(x: box.minX, y: box.minY)
                : CGPoint(x: box.minX, y: box.maxY + 10)
            text.frame = CGRect(x: origin.x, y: origin.y, width: ceil(size.width) + 24, height: ceil(size.height) + 14)
            text.string = NSAttributedString(string: label, attributes: [.font: font, .foregroundColor: textColor])
            text.backgroundColor = background.cgColor
            text.cornerRadius = 10
            text.isWrapped = true
            text.contentsScale = view.window?.backingScaleFactor ?? 2
            text.alignmentMode = .center
            container.addSublayer(text)
            hit = hit.union(text.frame)
        }
        let close = CATextLayer()
        close.string = NSAttributedString(string: "×", attributes: [.font: NSFont.systemFont(ofSize: 13, weight: .bold), .foregroundColor: NSColor.white])
        close.alignmentMode = .center
        close.frame = CGRect(x: hit.minX - 9, y: hit.minY - 9, width: 18, height: 18)
        close.cornerRadius = 9
        close.backgroundColor = NSColor.black.withAlphaComponent(0.85).cgColor
        close.contentsScale = view.window?.backingScaleFactor ?? 2
        close.isHidden = true
        container.addSublayer(close)
        root.addSublayer(container)
        marks[id] = Mark(
            layer: container, close: close,
            rect: hit.offsetBy(dx: frame.minX, dy: frame.minY),
            closeRect: close.frame.insetBy(dx: -6, dy: -6).offsetBy(dx: frame.minX, dy: frame.minY)
        )
        if let ttl = command.int("ttl_ms"), ttl > 0 {
            DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(ttl)) { [weak self] in self?.remove(id) }
        }
    }

    private func remove(_ id: Int) {
        marks.removeValue(forKey: id)?.layer.removeFromSuperlayer()
        if hovered == id {
            hovered = nil
            panels.forEach { $0.0.ignoresMouseEvents = true }
        }
    }

    private func trackHover() {
        let mouse = globalMouse()
        let next = marks.first { $0.value.rect.insetBy(dx: -12, dy: -12).contains(mouse) }?.key
        if next != hovered {
            if let hovered { marks[hovered]?.close.isHidden = true }
            hovered = next
            if let next { marks[next]?.close.isHidden = false }
        }
        let overClose = next.flatMap { marks[$0] }.map { $0.closeRect.contains(mouse) } ?? false
        panels.forEach { $0.0.ignoresMouseEvents = !overClose }
    }

    private func click(at point: CGPoint, on view: OverlayView) {
        guard let hovered, let mark = marks[hovered],
              mark.close.frame.insetBy(dx: -6, dy: -6).contains(point)
        else { return }
        remove(hovered)
        Wire.shared.event("annotation_dismissed", ["id": hovered])
    }

    private func showHud(_ state: String, detail: String?) {
        guard let view = panels.first?.1, let root = view.layer else { return }
        let layer = hud ?? CATextLayer()
        let text = [state, detail].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
        layer.string = NSAttributedString(string: text, attributes: [.font: NSFont.systemFont(ofSize: 12, weight: .medium), .foregroundColor: NSColor.white])
        layer.backgroundColor = NSColor.black.withAlphaComponent(0.72).cgColor
        layer.cornerRadius = 12
        layer.alignmentMode = .center
        layer.contentsScale = view.window?.backingScaleFactor ?? 2
        let width = min(420, CGFloat(text.count) * 7.5 + 28)
        layer.frame = CGRect(x: (root.bounds.width - width) / 2, y: root.bounds.height - 54, width: width, height: 24)
        layer.isHidden = text.isEmpty
        if hud == nil {
            root.addSublayer(layer)
            hud = layer
        }
    }
}
