import CoreGraphics
import Foundation
import ImageIO

enum AgentAvatarRenderer {
    private static let silhouettes = ["slender", "pocket", "petal", "flower", "star", "heart", "cloud", "diamond", "shield"]
    private static let defaultColor = "#f8c48b"
    private static let spread = 14.0
    private static let foldDepth = 15.0
    private static let eyeSize = 23.0
    private static let eyeGap = 42.0
    private static let expression = 0.85

    private typealias Point = (x: Double, y: Double)
    private typealias Curve = (Double, Double, Double, Double, Double, Double)

    private static let outlines: [String: (start: Point, curves: [Curve])] = [
        "heart": ((0, -46), [
            (12, -46, 16, -73, 43, -73), (86, -73, 96, -29, 76, 2),
            (59, 34, 28, 64, 10, 78), (4, 84, -4, 84, -10, 78),
            (-28, 64, -59, 34, -76, 2), (-96, -29, -86, -73, -43, -73),
            (-16, -73, -12, -46, 0, -46),
        ]),
        "cloud": ((0, -75), [
            (25, -75, 42, -54, 44, -32), (70, -45, 93, -23, 92, 0),
            (105, 30, 81, 62, 55, 62), (21, 64, -19, 64, -54, 62),
            (-84, 62, -100, 40, -96, 13), (-94, -10, -76, -24, -55, -23),
            (-59, -49, -35, -66, -15, -58), (-12, -68, -8, -75, 0, -75),
        ]),
        "diamond": ((0, -88), [
            (8, -88, 14, -77, 24, -66), (42, -46, 61, -25, 76, -10),
            (84, -2, 84, 2, 76, 10), (61, 25, 42, 46, 24, 66),
            (14, 77, 8, 88, 0, 88), (-8, 88, -14, 77, -24, 66),
            (-42, 46, -61, 25, -76, 10), (-84, 2, -84, -2, -76, -10),
            (-61, -25, -42, -46, -24, -66), (-14, -77, -8, -88, 0, -88),
        ]),
        "shield": ((0, -86), [
            (7, -86, 16, -74, 33, -67), (48, -60, 63, -56, 73, -54),
            (80, -53, 81, -49, 81, -41), (81, -26, 81, -7, 80, 10),
            (79, 42, 51, 60, 10, 84), (4, 88, -4, 88, -10, 84),
            (-51, 60, -79, 42, -80, 10), (-81, -7, -81, -26, -81, -41),
            (-81, -49, -80, -53, -73, -54), (-63, -56, -48, -60, -33, -67),
            (-16, -74, -7, -86, 0, -86),
        ]),
    ]

    static func pngData(shape: String, color: String, size: Int) -> Data? {
        let space = CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB()
        guard let context = CGContext(
            data: nil, width: size, height: size, bitsPerComponent: 8, bytesPerRow: 0, space: space,
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ) else { return nil }
        draw(in: context, shape: resolveSilhouette(shape), color: color, size: Double(size))
        guard let image = context.makeImage() else { return nil }
        let data = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(data, "public.png" as CFString, 1, nil) else { return nil }
        CGImageDestinationAddImage(destination, image, nil)
        return CGImageDestinationFinalize(destination) ? data as Data : nil
    }

    static func resolveSilhouette(_ shape: String) -> String {
        if silhouettes.contains(shape) { return shape }
        var hash: UInt32 = 0x811c_9dc5
        for unit in shape.utf16 { hash = (hash ^ UInt32(unit)) &* 0x0100_0193 }
        return silhouettes[Int(hash % UInt32(silhouettes.count))]
    }

    private static func draw(in context: CGContext, shape: String, color: String, size: Double) {
        let (hue, saturation, lightness) = appearance(color)
        context.translateBy(x: 0, y: size)
        context.scaleBy(x: size / 200, y: -size / 200)
        context.translateBy(x: 100, y: 100)
        context.scaleBy(x: shape == "slender" ? 0.86 : 1, y: 1)
        context.rotate(by: -0.06)
        let (paper, back) = sheets(shape)
        context.setFillColor(rgb(hue: hue + min(spread, 60) * 0.4, saturation: saturation * 0.85, lightness: max(0, lightness - 28)))
        context.addPath(back)
        context.addPath(paper)
        context.fillPath()
        context.setFillColor(rgb(hue: hue, saturation: saturation, lightness: lightness))
        context.addPath(paper)
        context.fillPath()
        context.addPath(paper)
        context.clip()
        context.translateBy(x: faceInset(shape), y: faceY(shape))
        context.setFillColor(lightness < 35
            ? rgb(hue: 40, saturation: 30, lightness: 98)
            : rgb(hue: 240, saturation: 15, lightness: 8))
        for side in [-1.0, 1.0] {
            context.addPath(eye(side: side))
            context.fillPath()
        }
    }

    private static func sheets(_ shape: String) -> (CGPath, CGPath) {
        let depth = (foldDepth - 45) * 0.35
        let paper = CGMutablePath()
        let back = CGMutablePath()
        switch shape {
        case "pocket":
            let tuck = 48 - depth * 0.6
            paper.move(to: p(-56, -68))
            curve(paper, -12, -73, 38, -73, 61, -64)
            curve(paper, 79, -57, 83, -31, 78, 0)
            curve(paper, 75, 24, tuck - 2, 31, tuck, 48)
            curve(paper, tuck + 2, 64, 12, 70, -40, 68)
            curve(paper, -69, 67, -81, 53, -81, 25)
            curve(paper, -83, -3, -84, -39, -75, -56)
            curve(paper, -71, -64, -64, -67, -56, -68)
            back.move(to: p(-56, -68))
            curve(back, -12, -73, 38, -73, 61, -64)
            curve(back, 84, -56, 87, -32, 86, 1)
            curve(back, 85, 36, 84, 61, 63, 73)
            curve(back, 41, 85, -12, 80, -43, 76)
            curve(back, -75, 72, -83, 52, -83, 23)
            curve(back, -85, -7, -84, -42, -75, -56)
            curve(back, -71, -64, -64, -67, -56, -68)
        case "petal":
            let tuck = 45 - depth * 0.65
            paper.move(to: p(10, -86))
            curve(paper, 33, -91, 68, -51, 73, -20)
            curve(paper, 80, 11, tuck - 5, 27, tuck, 47)
            curve(paper, tuck + 3, 66, 18, 78, -15, 78)
            curve(paper, -54, 78, -78, 52, -77, 17)
            curve(paper, -76, -19, -38, -74, 10, -86)
            back.move(to: p(10, -86))
            curve(back, 35, -92, 71, -55, 82, -19)
            curve(back, 94, 18, 81, 61, 51, 79)
            curve(back, 25, 95, -15, 90, -42, 72)
            curve(back, -69, 54, -81, 28, -77, 6)
            curve(back, -74, -27, -36, -75, 10, -86)
        case "slender":
            let seam = 49 - depth
            paper.move(to: p(-65, -61))
            curve(paper, -43, -84, 16, -85, 55, -73)
            curve(paper, 80, -65, 86, -41, 77, -13)
            curve(paper, 69, 12, seam - 6, 18, seam + 1, 43)
            curve(paper, seam + 7, 66, 27, 79, -9, 77)
            curve(paper, -56, 76, -79, 53, -83, 15)
            curve(paper, -87, -19, -83, -42, -65, -61)
            back.move(to: p(-65, -61))
            curve(back, -43, -84, 16, -85, 55, -73)
            curve(back, 89, -62, 96, -29, 80, 8)
            curve(back, 67, 39, 98, 49, 73, 72)
            curve(back, 48, 94, -11, 88, -43, 68)
            curve(back, -78, 51, -86, 12, -83, -15)
            curve(back, -85, -37, -77, -51, -65, -61)
        default:
            trace(paper, shape: shape, front: true)
            trace(back, shape: shape, front: false)
        }
        paper.closeSubpath()
        back.closeSubpath()
        return (paper, back)
    }

    private static func trace(_ path: CGMutablePath, shape: String, front: Bool) {
        let steps = 360
        for step in 0...steps {
            let angle = -Double.pi / 2 + Double(step) / Double(steps) * Double.pi * 2
            let point = contour(shape: shape, angle: angle, front: front)
            if step == 0 { path.move(to: p(point.x, point.y)) } else { path.addLine(to: p(point.x, point.y)) }
        }
    }

    private static func contour(shape: String, angle: Double, front: Bool) -> Point {
        let flower = shape == "flower"
        let petals = flower ? 6.0 : 5.0
        let tuck = 8 + foldDepth * 0.16
        let wave = cos(petals * (angle + Double.pi / 2))
        let radius = flower ? 58 + 28 * (0.08 + 0.92 * (wave + 1) / 2).squareRoot() : 73 + 17 * wave
        let symbol = outlines[shape]
        let point: Point = symbol.map { symbolPoint($0, angle: angle) } ?? (radius * cos(angle), radius * sin(angle))
        let bearing = symbol == nil ? angle : atan2(point.y, point.x)
        let edge = max(0, cos(bearing - 0.3))
        let fold = front ? tuck * edge * edge : 0
        return (point.x - fold * cos(bearing), point.y - fold * 0.45 * sin(bearing))
    }

    private static func symbolPoint(_ outline: (start: Point, curves: [Curve]), angle: Double) -> Point {
        let turn = (angle + Double.pi / 2) / (Double.pi * 2)
        let position = (turn.truncatingRemainder(dividingBy: 1) + 1).truncatingRemainder(dividingBy: 1) * Double(outline.curves.count)
        let index = min(Int(position), outline.curves.count - 1)
        let t = position - Double(index)
        let u = 1 - t
        let start = index == 0 ? outline.start : (outline.curves[index - 1].4, outline.curves[index - 1].5)
        let c = outline.curves[index]
        return (
            u * u * u * start.x + 3 * u * u * t * c.0 + 3 * u * t * t * c.2 + t * t * t * c.4,
            u * u * u * start.y + 3 * u * u * t * c.1 + 3 * u * t * t * c.3 + t * t * t * c.5
        )
    }

    private static func faceInset(_ shape: String) -> Double {
        switch shape {
        case "diamond": return 0
        case "petal": return -4
        case "slender", "pocket": return -12
        default: return -6
        }
    }

    private static func faceY(_ shape: String) -> Double {
        switch shape {
        case "cloud": return 8
        case "star": return 2
        default: return -4
        }
    }

    private static func eye(side: Double) -> CGPath {
        let open = 1 + (0.75 - 1) * expression
        let width = 0.45 + (0.53 - 0.45) * expression
        let smile = expression
        let angle = -0.08
        let center = side * eyeGap / 2
        let h = max(1.2, eyeSize * 0.96 * open)
        let w = eyeSize * width
        let radius = min(w, h)
        let lidRadius = min(w, max(1.2, eyeSize * 0.16))
        func vertex(_ corner: Int, _ a: Double) -> [Double] {
            let direction: Double = corner == 0 || corner == 3 ? 1 : -1
            return [
                direction * (w - radius) + cos(a) * radius,
                (corner < 2 ? 1 : -1) * (h - radius) + sin(a) * radius,
                direction * (w - lidRadius) + cos(a) * lidRadius,
                sin(a) * lidRadius,
            ]
        }
        let path = CGMutablePath()
        func plot(_ v: [Double]) {
            let smileY = v[3] - h * 0.6 * (1 - (v[2] / w) * (v[2] / w))
            let x = v[0] * (1 - smile) + v[2] * smile
            let y = v[1] * (1 - smile) + smileY * smile
            let projected = project(center + x * cos(angle) - y * sin(angle), x * sin(angle) + y * cos(angle))
            if path.isEmpty { path.move(to: projected) } else { path.addLine(to: projected) }
        }
        for corner in 0..<4 {
            for step in 0...10 { plot(vertex(corner, (Double(corner) + Double(step) / 10) * Double.pi / 2)) }
            let end = vertex(corner, Double(corner + 1) * Double.pi / 2)
            let next = vertex((corner + 1) % 4, Double(corner + 1) * Double.pi / 2)
            for step in 1...8 { plot(zip(end, next).map { $0 + ($1 - $0) * Double(step) / 8 }) }
        }
        path.closeSubpath()
        return path
    }

    private static func project(_ x: Double, _ y: Double) -> CGPoint {
        let radius = 86.0
        let z = max(1, radius * radius - x * x - y * y).squareRoot()
        let perspective = (360 - radius) / (360 - z)
        return p(x * perspective, y * perspective)
    }

    private static func appearance(_ color: String) -> (Double, Double, Double) {
        let hex = isHexColor(color) ? color : defaultColor
        let channels = [1, 3, 5].map { offset -> Double in
            let start = hex.index(hex.startIndex, offsetBy: offset)
            return Double(Int(hex[start..<hex.index(start, offsetBy: 2)], radix: 16) ?? 0) / 255
        }
        let (red, green, blue) = (channels[0], channels[1], channels[2])
        let high = max(red, green, blue)
        let low = min(red, green, blue)
        let delta = high - low
        let light = (high + low) / 2
        var hue = 0.0
        if delta > 0 {
            if high == red { hue = ((green - blue) / delta + 6).truncatingRemainder(dividingBy: 6) }
            else if high == green { hue = (blue - red) / delta + 2 }
            else { hue = (red - green) / delta + 4 }
        }
        let saturation = delta > 0 ? delta / (1 - abs(2 * light - 1)) * 100 : 0
        return (hue * 60, saturation, light * 100)
    }

    private static func isHexColor(_ color: String) -> Bool {
        color.count == 7 && color.hasPrefix("#") && color.dropFirst().allSatisfy(\.isHexDigit)
    }

    private static func rgb(hue: Double, saturation: Double, lightness: Double) -> CGColor {
        let light = lightness / 100
        let chroma = saturation / 100 * min(light, 1 - light)
        func channel(_ offset: Double) -> Double {
            let k = (offset + hue / 30).truncatingRemainder(dividingBy: 12)
            return light - chroma * max(-1, min(k - 3, 9 - k, 1))
        }
        return CGColor(srgbRed: channel(0), green: channel(8), blue: channel(4), alpha: 1)
    }

    private static func curve(_ path: CGMutablePath, _ c1x: Double, _ c1y: Double, _ c2x: Double, _ c2y: Double, _ x: Double, _ y: Double) {
        path.addCurve(to: p(x, y), control1: p(c1x, c1y), control2: p(c2x, c2y))
    }

    private static func p(_ x: Double, _ y: Double) -> CGPoint {
        CGPoint(x: x, y: y)
    }
}
