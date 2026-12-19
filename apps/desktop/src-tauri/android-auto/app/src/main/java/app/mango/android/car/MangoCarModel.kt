package app.mango.android.car

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import androidx.car.app.model.CarIcon
import androidx.core.graphics.drawable.IconCompat
import app.mango.car.MangoCarStore
import org.json.JSONArray
import org.json.JSONObject

data class CarAgent(
  val place: String,
  val bot: Long,
  val name: String,
  val shape: String,
  val color: String,
  val section: String,
  val status: String,
  val subtitle: String,
  val reply: String?,
) {
  val key get() = "$place:$bot"
  val needsYou get() = status == "needsYou"
}

data class CarChannel(val name: String, val members: Int, val subtitle: String)

data class CarVoice(val place: String, val bot: Long, val phase: String) {
  val active get() = phase == "connecting" || phase == "live"
}

data class CarSnapshot(val agents: List<CarAgent>, val channels: List<CarChannel>, val voice: CarVoice?) {
  companion object {
    val EMPTY = CarSnapshot(emptyList(), emptyList(), null)

    fun read(): CarSnapshot = MangoCarStore.snapshot?.let(::parse) ?: EMPTY

    fun parse(json: String): CarSnapshot {
      val root = JSONObject(json)
      val voice = root.optJSONObject("voice")?.let { CarVoice(it.getString("place"), it.getLong("bot"), it.getString("phase")) }
      return CarSnapshot(
        root.getJSONArray("agents").objects().map {
          val avatar = it.getJSONObject("avatar")
          CarAgent(
            it.getString("place"),
            it.getLong("bot"),
            it.getString("name"),
            avatar.getString("shape"),
            avatar.getString("color"),
            it.getString("section"),
            it.getString("status"),
            it.getString("subtitle"),
            if (it.isNull("reply")) null else it.getString("reply"),
          )
        },
        root.getJSONArray("channels").objects().map { CarChannel(it.getString("name"), it.getInt("members"), it.getString("subtitle")) },
        voice,
      )
    }

    private fun JSONArray.objects(): List<JSONObject> = (0 until length()).map(::getJSONObject)
  }
}

object CarAvatars {
  private const val SIZE = 96
  private val cache = HashMap<String, CarIcon>()

  fun icon(agent: CarAgent): CarIcon =
    cache.getOrPut("${agent.shape}:${agent.color}") {
      val bitmap = Bitmap.createBitmap(SIZE, SIZE, Bitmap.Config.ARGB_8888)
      val canvas = Canvas(bitmap)
      val paint = Paint(Paint.ANTI_ALIAS_FLAG)
      val color = runCatching { Color.parseColor(agent.color) }.getOrDefault(Color.parseColor("#f8c48b"))
      paint.color = color
      canvas.drawCircle(SIZE / 2f, SIZE / 2f, SIZE / 2f, paint)
      val hsv = FloatArray(3).also { Color.colorToHSV(color, it) }
      paint.color = if (hsv[2] < 0.35f) Color.WHITE else Color.parseColor("#14141a")
      for (side in listOf(-1, 1)) {
        val x = SIZE / 2f + side * SIZE * 0.18f
        canvas.drawOval(x - SIZE * 0.06f, SIZE * 0.36f, x + SIZE * 0.06f, SIZE * 0.56f, paint)
      }
      CarIcon.Builder(IconCompat.createWithBitmap(bitmap)).build()
    }
}
