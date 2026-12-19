import CarPlay
import UIKit

@objc(MangoCarPlaySceneDelegate)
final class MangoCarPlaySceneDelegate: UIResponder, CPTemplateApplicationSceneDelegate {
  private var car: MangoCarInterface?

  func templateApplicationScene(
    _ templateApplicationScene: CPTemplateApplicationScene,
    didConnect interfaceController: CPInterfaceController
  ) {
    car = MangoCarInterface(interfaceController)
  }

  func templateApplicationScene(
    _ templateApplicationScene: CPTemplateApplicationScene,
    didDisconnectInterfaceController interfaceController: CPInterfaceController
  ) {
    car?.disconnect()
    car = nil
  }
}

final class MangoCarInterface: NSObject, CPInterfaceControllerDelegate {
  private static let emptyTitle = ["Open Mango on your iPhone"]
  private static let sections = [("needsYou", "Needs you"), ("pinned", "Pinned"), ("recent", "Recent")]
  private static let connectTimeout = 15.0

  private let controller: CPInterfaceController
  private let agentsTab = CPListTemplate(title: "Agents", sections: [])
  private let channelsTab = CPListTemplate(title: "Channels", sections: [])
  private var snapshot = CarStore.snapshot()
  private var observer: NSObjectProtocol?
  private var detail: (template: CPInformationTemplate, key: String)?
  private var voice: (template: CPVoiceControlTemplate, place: String, bot: Int, joined: Bool)?
  private var connectTimeout: DispatchWorkItem?

  init(_ controller: CPInterfaceController) {
    self.controller = controller
    super.init()
    controller.delegate = self
    agentsTab.tabTitle = "Agents"
    agentsTab.tabImage = UIImage(systemName: "person")
    agentsTab.emptyViewTitleVariants = Self.emptyTitle
    channelsTab.tabTitle = "Channels"
    channelsTab.tabImage = UIImage(systemName: "person.2")
    channelsTab.emptyViewTitleVariants = Self.emptyTitle
    render()
    controller.setRootTemplate(CPTabBarTemplate(templates: [agentsTab, channelsTab]), animated: false, completion: nil)
    observer = NotificationCenter.default.addObserver(
      forName: CarStore.snapshotChanged, object: nil, queue: .main
    ) { [weak self] _ in
      guard let self else { return }
      self.snapshot = CarStore.snapshot()
      self.render()
    }
  }

  func disconnect() {
    if let observer { NotificationCenter.default.removeObserver(observer) }
    observer = nil
    stopVoice()
  }

  func templateDidDisappear(_ aTemplate: CPTemplate, animated: Bool) {
    if aTemplate === voice?.template { stopVoice() }
    if aTemplate === detail?.template, !controller.templates.contains(where: { $0 === aTemplate }) { detail = nil }
  }

  private func render() {
    let limit = Int(CPListTemplate.maximumItemCount)
    var left = limit
    agentsTab.updateSections(Self.sections.compactMap { section, header in
      let agents = snapshot.agents.filter { $0.section == section }.prefix(left)
      left -= agents.count
      return agents.isEmpty ? nil : CPListSection(items: agents.map(agentItem), header: header, sectionIndexTitle: nil)
    })
    let channels = snapshot.channels.prefix(limit).map(channelItem)
    channelsTab.updateSections(channels.isEmpty ? [] : [CPListSection(items: Array(channels))])
    if let detail, let agent = agent(detail.key) {
      detail.template.items = infoItems(agent)
      detail.template.actions = actions(agent)
    }
    followVoice()
  }

  private func agent(_ key: String) -> CarAgent? {
    snapshot.agents.first { $0.key == key }
  }

  private func agentItem(_ agent: CarAgent) -> CPListItem {
    let item = CPListItem(text: agent.name, detailText: agent.subtitle, image: CarAvatars.image(agent.avatar, size: CPListItem.maximumImageSize, scale: controller.carTraitCollection.displayScale))
    item.accessoryType = .disclosureIndicator
    item.handler = { [weak self] _, completion in
      self?.showAgent(agent)
      completion()
    }
    return item
  }

  private func channelItem(_ channel: CarChannel) -> CPListItem {
    let item = CPListItem(text: channel.name, detailText: channel.subtitle, image: UIImage(systemName: "person.3"))
    item.accessoryType = .disclosureIndicator
    item.handler = { [weak self] _, completion in
      let members = CPInformationItem(title: "Agents", detail: String(channel.members))
      let status = CPInformationItem(title: "Status", detail: channel.subtitle)
      self?.controller.pushTemplate(
        CPInformationTemplate(title: channel.name, layout: .leading, items: [status, members], actions: []),
        animated: true, completion: nil)
      completion()
    }
    return item
  }

  private func showAgent(_ agent: CarAgent) {
    CarStore.enqueue(.refresh, place: agent.place, bot: agent.bot)
    let template = CPInformationTemplate(title: agent.name, layout: .leading, items: infoItems(agent), actions: actions(agent))
    detail = (template, agent.key)
    controller.pushTemplate(template, animated: true, completion: nil)
  }

  private func infoItems(_ agent: CarAgent) -> [CPInformationItem] {
    [CPInformationItem(title: "Status", detail: agent.subtitle)]
      + (agent.reply.map { [CPInformationItem(title: "Latest reply", detail: $0)] } ?? [])
  }

  private func actions(_ agent: CarAgent) -> [CPTextButton] {
    let talk = CPTextButton(title: "Talk", textStyle: .confirm) { [weak self] _ in self?.startVoice(agent) }
    guard agent.needsYou else { return [talk] }
    let approve = CPTextButton(title: "Approve", textStyle: .normal) { [weak self] _ in self?.answer(.approve, agent) }
    let hold = CPTextButton(title: "Hold", textStyle: .cancel) { [weak self] _ in self?.answer(.hold, agent) }
    return [talk, approve, hold]
  }

  private func answer(_ kind: CarActionKind, _ agent: CarAgent) {
    CarStore.enqueue(kind, place: agent.place, bot: agent.bot)
    controller.popTemplate(animated: true, completion: nil)
  }

  private func startVoice(_ agent: CarAgent) {
    guard voice == nil else { return }
    let states = [
      CPVoiceControlState(identifier: "connecting", titleVariants: ["Connecting to \(agent.name)"], image: nil, repeats: false),
      CPVoiceControlState(identifier: "live", titleVariants: ["Talking with \(agent.name)"], image: nil, repeats: true),
    ]
    let template = CPVoiceControlTemplate(voiceControlStates: states)
    if #available(iOS 26.4, *) {
      template.trailingNavigationBarButtons = [CPBarButton(title: "End") { [weak self] _ in self?.stopVoice() }]
    }
    voice = (template, agent.place, agent.bot, false)
    CarAudio.activate()
    CarStore.enqueue(.voice, place: agent.place, bot: agent.bot)
    let timeout = DispatchWorkItem { [weak self] in
      if self?.voice?.joined == false { self?.stopVoice() }
    }
    connectTimeout = timeout
    DispatchQueue.main.asyncAfter(deadline: .now() + Self.connectTimeout, execute: timeout)
    controller.presentTemplate(template, animated: true) { [weak self] presented, _ in
      if presented {
        template.activateVoiceControlState(withIdentifier: "connecting")
      } else {
        self?.stopVoice()
      }
    }
  }

  private func followVoice() {
    guard let current = voice else { return }
    if let call = snapshot.voice, call.place == current.place, call.bot == current.bot, call.active {
      voice?.joined = true
      current.template.activateVoiceControlState(withIdentifier: call.phase)
    } else if current.joined {
      finishVoice()
    }
  }

  private func stopVoice() {
    guard let current = voice else { return }
    CarStore.enqueue(.endVoice, place: current.place, bot: current.bot)
    finishVoice()
  }

  private func finishVoice() {
    guard let current = voice else { return }
    voice = nil
    connectTimeout?.cancel()
    connectTimeout = nil
    CarAudio.release()
    if controller.presentedTemplate === current.template {
      controller.dismissTemplate(animated: true, completion: nil)
    }
  }
}
