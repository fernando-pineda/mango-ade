import Foundation
import Intents
import UserNotifications

final class NotificationService: UNNotificationServiceExtension {
    private static let avatarSize = 256

    private let lock = NSLock()
    private var contentHandler: ((UNNotificationContent) -> Void)?
    private var bestAttempt: UNMutableNotificationContent?

    override func didReceive(
        _ request: UNNotificationRequest,
        withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void
    ) {
        guard let content = request.content.mutableCopy() as? UNMutableNotificationContent else {
            contentHandler(request.content)
            return
        }
        lock.lock()
        self.contentHandler = contentHandler
        bestAttempt = content
        lock.unlock()
        let info = content.userInfo
        guard
            let avatar = info["avatar"] as? [String: Any],
            let shape = avatar["shape"] as? String,
            let color = avatar["color"] as? String,
            let png = AgentAvatarRenderer.pngData(shape: shape, color: color, size: Self.avatarSize)
        else {
            deliver(content)
            return
        }
        let name = (info["bot_name"] as? String) ?? content.title
        let conversation = "bot:\(info["place"] as? String ?? "host"):\(info["bot"].map { "\($0)" } ?? name)"
        content.threadIdentifier = conversation
        if let communication = communicationContent(content, sender: name, conversation: conversation, avatar: png) {
            deliver(communication)
            return
        }
        if let attachment = thumbnail(png) {
            content.attachments = [attachment]
        }
        deliver(content)
    }

    override func serviceExtensionTimeWillExpire() {
        lock.lock()
        let content = bestAttempt
        lock.unlock()
        if let content {
            deliver(content)
        }
    }

    private func deliver(_ content: UNNotificationContent) {
        lock.lock()
        let handler = contentHandler
        contentHandler = nil
        lock.unlock()
        handler?(content)
    }

    private func communicationContent(
        _ content: UNNotificationContent,
        sender name: String,
        conversation: String,
        avatar: Data
    ) -> UNNotificationContent? {
        let image = INImage(imageData: avatar)
        let sender = INPerson(
            personHandle: INPersonHandle(value: conversation, type: .unknown),
            nameComponents: nil,
            displayName: name,
            image: image,
            contactIdentifier: nil,
            customIdentifier: conversation
        )
        let intent = INSendMessageIntent(
            recipients: nil,
            outgoingMessageType: .outgoingMessageText,
            content: content.body,
            speakableGroupName: nil,
            conversationIdentifier: conversation,
            serviceName: nil,
            sender: sender,
            attachments: nil
        )
        intent.setImage(image, forParameterNamed: \.sender)
        let interaction = INInteraction(intent: intent, response: nil)
        interaction.direction = .incoming
        interaction.donate(completion: nil)
        return try? content.updating(from: intent)
    }

    private func thumbnail(_ png: Data) -> UNNotificationAttachment? {
        let url = FileManager.default.temporaryDirectory
            .appendingPathComponent(UUID().uuidString)
            .appendingPathExtension("png")
        do {
            try png.write(to: url)
            return try UNNotificationAttachment(identifier: "avatar", url: url)
        } catch {
            return nil
        }
    }
}
