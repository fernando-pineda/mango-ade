import AppKit

final class Pill {
    private let height: CGFloat = 52
    private let lift: CGFloat = 36
    private let badgeSize: CGFloat = 36
    private let iconSize: CGFloat = 22
    private let gap: CGFloat = 11
    private let font = NSFont.systemFont(ofSize: 15, weight: .regular)
    private let shell: NSView
    private let content = NSView()
    private let icon = NSImageView()
    private let words = NSTextField(labelWithString: "")
    private let badge = NSView()
    private let wave = NSImageView()

    init(accent: NSColor) {
        shell = Pill.glass(around: content, radius: height / 2)
        icon.image = Pill.symbol("cursorarrow.motionlines", size: 17)
        icon.contentTintColor = .labelColor
        words.font = font
        words.textColor = .labelColor
        words.lineBreakMode = .byTruncatingHead
        words.maximumNumberOfLines = 1
        badge.wantsLayer = true
        badge.layer?.backgroundColor = accent.cgColor
        badge.layer?.cornerRadius = badgeSize / 2
        wave.image = Pill.symbol("waveform", size: 15)
        wave.contentTintColor = .white
        badge.addSubview(wave)
        [icon, words, badge].forEach(content.addSubview)
    }

    private static func symbol(_ name: String, size: CGFloat) -> NSImage? {
        NSImage(systemSymbolName: name, accessibilityDescription: nil)?
            .withSymbolConfiguration(NSImage.SymbolConfiguration(pointSize: size, weight: .medium))
    }

    private static func glass(around content: NSView, radius: CGFloat) -> NSView {
        if #available(macOS 26.0, *) {
            let glass = NSGlassEffectView()
            glass.cornerRadius = radius
            glass.contentView = content
            return glass
        }
        let blur = NSVisualEffectView()
        blur.material = .hudWindow
        blur.blendingMode = .behindWindow
        blur.state = .active
        blur.wantsLayer = true
        blur.layer?.cornerRadius = radius
        blur.layer?.masksToBounds = true
        content.autoresizingMask = [.width, .height]
        blur.addSubview(content)
        return blur
    }

    func show(_ text: String, in host: NSView) {
        let line = text.split(whereSeparator: \.isNewline).joined(separator: "  ")
        guard !line.isEmpty else {
            hide()
            return
        }
        let measured = ceil((line as NSString).size(withAttributes: [.font: font]).width) + 4
        let wordsWidth = min(max(measured, 140), min(520, host.bounds.width - 240))
        let width = 16 + iconSize + gap + wordsWidth + gap + badgeSize + 8
        let top = host.isFlipped ? host.bounds.height - height - lift : lift
        if shell.superview !== host {
            shell.removeFromSuperview()
            host.addSubview(shell)
        }
        words.stringValue = line
        shell.frame = CGRect(x: (host.bounds.width - width) / 2, y: top, width: width, height: height)
        content.frame = CGRect(x: 0, y: 0, width: width, height: height)
        icon.frame = CGRect(x: 16, y: (height - iconSize) / 2, width: iconSize, height: iconSize)
        words.frame = CGRect(x: 16 + iconSize + gap, y: (height - 20) / 2, width: wordsWidth, height: 20)
        badge.frame = CGRect(x: width - 8 - badgeSize, y: (height - badgeSize) / 2, width: badgeSize, height: badgeSize)
        wave.frame = badge.bounds
        shell.isHidden = false
    }

    func hide() {
        shell.isHidden = true
    }
}