package app.mango.open

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import android.webkit.MimeTypeMap
import androidx.core.content.FileProvider
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.Plugin
import java.io.File

@InvokeArg
class OpenFileArgs {
  lateinit var path: String
}

@InvokeArg
class ShareFilesArgs {
  lateinit var paths: Array<String>
}

@TauriPlugin
class MangoOpenPlugin(private val activity: Activity) : Plugin(activity) {
  @Command
  fun openFile(invoke: Invoke) {
    val args = invoke.parseArgs(OpenFileArgs::class.java)
    val file = File(args.path)
    val uri = contentUri(file) ?: return invoke.reject("this file cannot be shared from Mango")
    val mime = mimeOf(file, uri)
    val view = Intent(Intent.ACTION_VIEW).apply {
      setDataAndType(uri, mime)
      addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    }
    val share = Intent(Intent.ACTION_SEND).apply {
      type = mime
      putExtra(Intent.EXTRA_STREAM, uri)
      addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    }
    val chooser = Intent.createChooser(view, file.name).apply {
      putExtra(Intent.EXTRA_INITIAL_INTENTS, arrayOf(share))
    }
    present(invoke, chooser)
  }

  @Command
  fun shareFiles(invoke: Invoke) {
    val args = invoke.parseArgs(ShareFilesArgs::class.java)
    val files = args.paths.map(::File)
    val uris = files.map { file -> contentUri(file) ?: return invoke.reject("${file.name} cannot be shared from Mango") }
    if (uris.isEmpty()) return invoke.reject("nothing to share")
    val mimes = files.zip(uris).map { (file, uri) -> mimeOf(file, uri) }.distinct()
    val send = if (uris.size == 1) {
      Intent(Intent.ACTION_SEND).apply { putExtra(Intent.EXTRA_STREAM, uris[0]) }
    } else {
      Intent(Intent.ACTION_SEND_MULTIPLE).apply { putParcelableArrayListExtra(Intent.EXTRA_STREAM, ArrayList(uris)) }
    }.apply {
      type = mimes.singleOrNull() ?: "*/*"
      addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    }
    present(invoke, Intent.createChooser(send, null))
  }

  private fun contentUri(file: File): Uri? =
    try {
      FileProvider.getUriForFile(activity, "${activity.packageName}.mango.open", file)
    } catch (error: IllegalArgumentException) {
      null
    }

  private fun mimeOf(file: File, uri: Uri): String =
    MimeTypeMap.getSingleton().getMimeTypeFromExtension(file.extension.lowercase())
      ?: activity.contentResolver.getType(uri)
      ?: "application/octet-stream"

  private fun present(invoke: Invoke, chooser: Intent) {
    chooser.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    activity.runOnUiThread {
      try {
        activity.startActivity(chooser)
        invoke.resolve()
      } catch (error: ActivityNotFoundException) {
        invoke.reject("no app on this device opens this file")
      }
    }
  }
}
