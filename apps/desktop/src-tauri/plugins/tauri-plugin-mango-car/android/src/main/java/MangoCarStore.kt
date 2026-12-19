package app.mango.car

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.util.Log
import java.io.File
import java.util.UUID
import java.util.concurrent.CopyOnWriteArraySet
import org.json.JSONArray
import org.json.JSONObject

object MangoCarStore {
  private const val FOLDER = "mango-car"
  private const val ACTIONS = "car-actions.json"

  private val main = Handler(Looper.getMainLooper())
  private val snapshotListeners = CopyOnWriteArraySet<() -> Unit>()
  private val actionListeners = CopyOnWriteArraySet<() -> Unit>()

  @Volatile
  var snapshot: String? = null
    private set

  fun writeSnapshot(json: String) {
    snapshot = json
    notify(snapshotListeners)
  }

  @Synchronized
  fun enqueue(context: Context, kind: String, place: String, bot: Long) {
    val queue = queue(context).put(
      JSONObject()
        .put("id", UUID.randomUUID().toString())
        .put("kind", kind)
        .put("place", place)
        .put("bot", bot)
        .put("atMs", System.currentTimeMillis()),
    )
    write(file(context, ACTIONS), queue.toString())
    notify(actionListeners)
  }

  @Synchronized
  fun pending(context: Context): String = queue(context).toString()

  @Synchronized
  fun ack(context: Context, ids: Set<String>) {
    val queue = queue(context)
    val left = JSONArray()
    for (index in 0 until queue.length()) {
      val action = queue.getJSONObject(index)
      if (action.optString("id") !in ids) left.put(action)
    }
    val target = file(context, ACTIONS)
    if (left.length() == 0) target.delete() else write(target, left.toString())
  }

  fun onSnapshot(listener: () -> Unit): () -> Unit = listen(snapshotListeners, listener)

  fun onAction(listener: () -> Unit): () -> Unit = listen(actionListeners, listener)

  private fun listen(listeners: MutableSet<() -> Unit>, listener: () -> Unit): () -> Unit {
    listeners.add(listener)
    return { listeners.remove(listener) }
  }

  private fun notify(listeners: Set<() -> Unit>) {
    main.post { listeners.forEach { it() } }
  }

  private fun queue(context: Context): JSONArray {
    val target = file(context, ACTIONS)
    if (!target.exists()) return JSONArray()
    return runCatching { JSONArray(target.readText()) }.getOrElse { error ->
      Log.w("MangoCar", "dropping an unreadable action queue", error)
      JSONArray()
    }
  }

  private fun file(context: Context, name: String): File =
    File(context.filesDir, FOLDER).apply { mkdirs() }.resolve(name)

  private fun write(target: File, text: String) {
    val temporary = File(target.parentFile, "${target.name}.tmp")
    temporary.writeText(text)
    if (!temporary.renameTo(target)) error("cannot replace ${target.name}")
  }
}
