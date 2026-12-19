package app.mango.car

import android.app.Activity
import android.content.pm.PackageManager
import android.os.Build
import android.webkit.WebView
import androidx.appcompat.app.AppCompatActivity
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin

private const val CAR_APPLICATION = "com.google.android.gms.car.application"

@InvokeArg
class SyncCarArgs {
  lateinit var snapshot: String
}

@InvokeArg
class AckCarArgs {
  lateinit var ids: Array<String>
}

@TauriPlugin
class MangoCarPlugin(private val activity: Activity) : Plugin(activity) {
  private val supported by lazy { declaresCarApp() }
  private var stopListening: (() -> Unit)? = null

  override fun load(webView: WebView) {
    super.load(webView)
    if (supported) stopListening = MangoCarStore.onAction { trigger("carAction", JSObject()) }
  }

  override fun onDestroy(activity: AppCompatActivity) {
    stopListening?.invoke()
    stopListening = null
  }

  @Command
  fun syncCar(invoke: Invoke) {
    val args = invoke.parseArgs(SyncCarArgs::class.java)
    if (!supported) return invoke.resolve(JSObject().put("status", "unavailable"))
    MangoCarStore.writeSnapshot(args.snapshot)
    invoke.resolve(JSObject().put("status", "written"))
  }

  @Command
  fun pendingActions(invoke: Invoke) {
    invoke.resolve(JSObject().put("actions", MangoCarStore.pending(activity)))
  }

  @Command
  fun ackActions(invoke: Invoke) {
    val args = invoke.parseArgs(AckCarArgs::class.java)
    MangoCarStore.ack(activity, args.ids.toSet())
    invoke.resolve()
  }

  private fun declaresCarApp(): Boolean {
    val manager = activity.packageManager
    val info = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      manager.getApplicationInfo(activity.packageName, PackageManager.ApplicationInfoFlags.of(PackageManager.GET_META_DATA.toLong()))
    } else {
      @Suppress("DEPRECATION")
      manager.getApplicationInfo(activity.packageName, PackageManager.GET_META_DATA)
    }
    return info.metaData?.containsKey(CAR_APPLICATION) == true
  }
}
