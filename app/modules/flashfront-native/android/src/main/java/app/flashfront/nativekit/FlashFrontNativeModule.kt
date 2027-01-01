package app.flashfront.nativekit

import android.content.Context
import android.graphics.Bitmap
import android.net.wifi.WifiManager
import android.os.Build
import android.view.WindowManager
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.BufferedOutputStream
import java.io.File
import java.io.FileOutputStream
import java.net.URI
import java.nio.ByteBuffer

/** The few things JS is too slow for or can't do: JPEG encoding, and keeping Wi-Fi and the screen awake. */
class FlashFrontNativeModule : Module() {
  private var wifiLock: WifiManager.WifiLock? = null

  override fun definition() = ModuleDefinition {
    Name("FlashFrontNative")

    // 8-bit RGBA pixels -> a JPEG file. Runs off the JS thread. ByteArray, because it is copied as the
    // call is made: an ArrayBuffer is only read later, which fails if the JS thread is busy by then.
    AsyncFunction("saveJpeg") { rgba: ByteArray, width: Int, height: Int, quality: Int, uri: String ->
      if (rgba.size != width * height * 4) {
        throw CodedException("Expected ${width * height * 4} bytes of pixels, got ${rgba.size}")
      }
      val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
      try {
        bitmap.setHasAlpha(false)
        bitmap.copyPixelsFromBuffer(ByteBuffer.wrap(rgba))
        val ok = BufferedOutputStream(FileOutputStream(File(URI(uri))), 1 shl 16).use {
          bitmap.compress(Bitmap.CompressFormat.JPEG, quality, it)
        }
        if (!ok) throw CodedException("Android couldn't encode the JPEG")
      } finally {
        bitmap.recycle()
      }
    }

    // Stop the phone's Wi-Fi radio from napping between packets while photos come over.
    Function("holdWifi") { on: Boolean ->
      if (on) {
        if (wifiLock == null) {
          val context = appContext.reactContext ?: throw Exceptions.ReactContextLost()
          val wifi = context.applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager
          @Suppress("DEPRECATION")
          val mode = if (Build.VERSION.SDK_INT >= 34) WifiManager.WIFI_MODE_FULL_LOW_LATENCY else WifiManager.WIFI_MODE_FULL_HIGH_PERF
          wifiLock = wifi.createWifiLock(mode, "FlashFront:download").apply { setReferenceCounted(false) }
        }
        wifiLock?.acquire()
      } else {
        releaseWifi()
      }
    }

    AsyncFunction("keepScreenOn") { on: Boolean ->
      val window = appContext.currentActivity?.window
      if (on) {
        window?.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
      } else {
        window?.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
      }
      Unit
    }.runOnQueue(Queues.MAIN)

    OnDestroy { releaseWifi() }
  }

  private fun releaseWifi() {
    wifiLock?.let { if (it.isHeld) it.release() }
  }
}
