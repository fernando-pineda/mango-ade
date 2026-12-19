package app.mango.android.car

import android.os.Handler
import android.os.Looper
import androidx.car.app.CarContext
import androidx.car.app.CarToast
import androidx.car.app.Screen
import androidx.car.app.constraints.ConstraintManager
import androidx.car.app.model.Action
import androidx.car.app.model.CarIcon
import androidx.car.app.model.Header
import androidx.car.app.model.ItemList
import androidx.car.app.model.ListTemplate
import androidx.car.app.model.MessageTemplate
import androidx.car.app.model.Pane
import androidx.car.app.model.PaneTemplate
import androidx.car.app.model.Row
import androidx.car.app.model.SectionedItemList
import androidx.car.app.model.Tab
import androidx.car.app.model.TabContents
import androidx.car.app.model.TabTemplate
import androidx.car.app.model.Template
import androidx.core.graphics.drawable.IconCompat
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import app.mango.android.R
import app.mango.car.MangoCarStore

private const val AGENTS = "agents"
private const val CHANNELS = "channels"
private const val EMPTY_MESSAGE = "Open Mango on your phone"
private const val CONNECT_TIMEOUT_MS = 15_000L
private val SECTIONS = listOf("needsYou" to "Needs you", "pinned" to "Pinned", "recent" to "Recent")

abstract class SnapshotScreen(carContext: CarContext) : Screen(carContext) {
  protected var snapshot = CarSnapshot.read()

  init {
    lifecycle.addObserver(
      object : DefaultLifecycleObserver {
        private var stop: (() -> Unit)? = null

        override fun onStart(owner: LifecycleOwner) {
          stop = MangoCarStore.onSnapshot(this@SnapshotScreen::refresh)
          refresh()
        }

        override fun onStop(owner: LifecycleOwner) {
          stop?.invoke()
          stop = null
        }
      },
    )
  }

  private fun refresh() {
    snapshot = CarSnapshot.read()
    onSnapshot()
  }

  protected open fun onSnapshot() = invalidate()

  protected fun enqueue(kind: String, agent: CarAgent) = MangoCarStore.enqueue(carContext, kind, agent.place, agent.bot)

  protected fun header(title: String, vararg end: Action): Header =
    Header.Builder().setTitle(title).setStartHeaderAction(Action.BACK).apply { end.forEach(::addEndHeaderAction) }.build()

  protected fun icon(resource: Int): CarIcon = CarIcon.Builder(IconCompat.createWithResource(carContext, resource)).build()

  protected fun action(title: String, onClick: () -> Unit): Action = Action.Builder().setTitle(title).setOnClickListener { onClick() }.build()
}

class MangoTabsScreen(carContext: CarContext) : SnapshotScreen(carContext) {
  private var active = AGENTS

  override fun onGetTemplate(): Template =
    TabTemplate.Builder(
      object : TabTemplate.TabCallback {
        override fun onTabSelected(tabContentId: String) {
          active = tabContentId
          invalidate()
        }
      },
    )
      .setHeaderAction(Action.APP_ICON)
      .addTab(tab("Agents", R.drawable.mango_car_agents, AGENTS))
      .addTab(tab("Channels", R.drawable.mango_car_channels, CHANNELS))
      .setTabContents(TabContents.Builder(if (active == CHANNELS) channels() else agents()).build())
      .setActiveTabContentId(active)
      .build()

  private fun tab(title: String, resource: Int, id: String): Tab =
    Tab.Builder()
      .setTitle(title)
      .setIcon(icon(resource))
      .setContentId(id)
      .build()

  private fun limit(): Int = carContext.getCarService(ConstraintManager::class.java).getContentLimit(ConstraintManager.CONTENT_LIMIT_TYPE_LIST)

  private fun agents(): ListTemplate {
    var left = limit()
    val builder = ListTemplate.Builder()
    var shown = 0
    for ((section, title) in SECTIONS) {
      val agents = snapshot.agents.filter { it.section == section }.take(left)
      if (agents.isEmpty()) continue
      left -= agents.size
      shown += agents.size
      val rows = ItemList.Builder().apply { agents.forEach { addItem(agentRow(it)) } }.build()
      builder.addSectionedList(SectionedItemList.create(rows, title))
    }
    return if (shown == 0) empty() else builder.build()
  }

  private fun channels(): ListTemplate {
    val channels = snapshot.channels.take(limit())
    if (channels.isEmpty()) return empty()
    val rows = ItemList.Builder()
    for (channel in channels) {
      rows.addItem(
        Row.Builder()
          .setTitle(channel.name)
          .addText(channel.subtitle)
          .setImage(icon(R.drawable.mango_car_channels))
          .setBrowsable(true)
          .setOnClickListener { screenManager.push(MangoChannelScreen(carContext, channel)) }
          .build(),
      )
    }
    return ListTemplate.Builder().setSingleList(rows.build()).build()
  }

  private fun agentRow(agent: CarAgent): Row =
    Row.Builder()
      .setTitle(agent.name)
      .addText(agent.subtitle)
      .setImage(CarAvatars.icon(agent))
      .setBrowsable(true)
      .setOnClickListener {
        enqueue("refresh", agent)
        screenManager.push(MangoAgentScreen(carContext, agent.key))
      }
      .build()

  private fun empty(): ListTemplate =
    ListTemplate.Builder().setSingleList(ItemList.Builder().setNoItemsMessage(EMPTY_MESSAGE).build()).build()
}

class MangoAgentScreen(carContext: CarContext, private val key: String) : SnapshotScreen(carContext) {
  override fun onGetTemplate(): Template {
    val agent = snapshot.agents.firstOrNull { it.key == key }
      ?: return MessageTemplate.Builder("This agent is not available right now").setHeader(header("Mango")).build()
    val pane = Pane.Builder().addRow(Row.Builder().setTitle("Status").addText(agent.subtitle).build())
    agent.reply?.let { pane.addRow(Row.Builder().setTitle("Latest reply").addText(it).build()) }
    val talk = Action.Builder()
      .setTitle("Talk")
      .setIcon(icon(R.drawable.mango_car_talk))
      .setOnClickListener { screenManager.push(MangoVoiceScreen(carContext, agent)) }
      .build()
    if (!agent.needsYou) return PaneTemplate.Builder(pane.addAction(talk).build()).setHeader(header(agent.name)).build()
    pane.addAction(send("Approve", "approve", agent)).addAction(send("Hold", "hold", agent))
    return PaneTemplate.Builder(pane.build()).setHeader(header(agent.name, talk)).build()
  }

  private fun send(title: String, kind: String, agent: CarAgent): Action =
    action(title) {
      enqueue(kind, agent)
      CarToast.makeText(carContext, "Sent to ${agent.name}", CarToast.LENGTH_SHORT).show()
      screenManager.pop()
    }
}

class MangoChannelScreen(carContext: CarContext, private val channel: CarChannel) : SnapshotScreen(carContext) {
  override fun onGetTemplate(): Template =
    PaneTemplate.Builder(
      Pane.Builder()
        .addRow(Row.Builder().setTitle("Status").addText(channel.subtitle).build())
        .addRow(Row.Builder().setTitle("Agents").addText(channel.members.toString()).build())
        .build(),
    ).setHeader(header(channel.name)).build()
}

class MangoVoiceScreen(carContext: CarContext, private val agent: CarAgent) : SnapshotScreen(carContext) {
  private val main = Handler(Looper.getMainLooper())
  private val giveUp = Runnable { if (!joined) screenManager.pop() }
  private var joined = false
  private var ended = false

  init {
    enqueue("voice", agent)
    main.postDelayed(giveUp, CONNECT_TIMEOUT_MS)
    lifecycle.addObserver(
      object : DefaultLifecycleObserver {
        override fun onDestroy(owner: LifecycleOwner) {
          main.removeCallbacks(giveUp)
          if (!ended) enqueue("endVoice", agent)
        }
      },
    )
  }

  override fun onSnapshot() {
    val voice = snapshot.voice?.takeIf { it.place == agent.place && it.bot == agent.bot }
    if (voice?.active == true) joined = true
    if (joined && voice?.active != true) {
      ended = true
      screenManager.pop()
      return
    }
    invalidate()
  }

  override fun onGetTemplate(): Template {
    val live = snapshot.voice?.let { it.place == agent.place && it.bot == agent.bot && it.phase == "live" } == true
    val message = if (live) "Talking with ${agent.name}" else "Connecting to ${agent.name}"
    return MessageTemplate.Builder(message)
      .setHeader(header("Voice"))
      .addAction(action("End") { screenManager.pop() })
      .build()
  }
}
