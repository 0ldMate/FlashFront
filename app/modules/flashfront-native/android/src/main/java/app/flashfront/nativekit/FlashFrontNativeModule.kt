package app.flashfront.nativekit

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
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
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicInteger

/** The few things JS is too slow for or can't do: JPEG encoding, and keeping Wi-Fi and the screen awake. */
class FlashFrontNativeModule : Module() {
  /** Big pictures being put together from strips of rows, by id. */
  private val pictures = ConcurrentHashMap<Int, Bitmap>()
  private val nextId = AtomicInteger(1)
  private var wifiLock: WifiManager.WifiLock? = null

  override fun definition() = ModuleDefinition {
    Name("FlashFrontNative")

    // 8-bit RGBA pixels -> a JPEG file. Runs off the JS thread. ByteArray, because it is copied as the
    // call is made: an ArrayBuffer is only read later, which fails if the JS thread is busy by then.
    AsyncFunction("saveJpeg") { rgba: ByteArray, width: Int, height: Int, quality: Int, uri: String ->
      val bitmap = toBitmap(rgba, width, height)
      try {
        compress(bitmap, quality, uri)
      } finally {
        bitmap.recycle()
      }
    }

    // A full-resolution JPEG, built from strips so the pixels never sit in one huge array:
    // begin -> addRows (any number) -> finish, or cancel.
    AsyncFunction("beginPicture") { width: Int, height: Int ->
      val id = nextId.getAndIncrement()
      try {
        pictures[id] = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888).apply { setHasAlpha(false) }
      } catch (e: OutOfMemoryError) {
        throw CodedException("Not enough free memory for a full-resolution photo")
      }
      id
    }

    AsyncFunction("addRows") { id: Int, rgba: ByteArray, y: Int, rows: Int ->
      val picture = pictures[id] ?: throw CodedException("This picture was closed")
      val strip = toBitmap(rgba, picture.width, rows)
      try {
        Canvas(picture).drawBitmap(strip, 0f, y.toFloat(), null)
      } finally {
        strip.recycle()
      }
    }

    AsyncFunction("finishPicture") { id: Int, quality: Int, uri: String ->
      val picture = pictures.remove(id) ?: throw CodedException("This picture was closed")
      try {
        compress(picture, quality, uri)
      } finally {
        picture.recycle()
      }
    }

    AsyncFunction("cancelPicture") { id: Int ->
      pictures.remove(id)?.recycle()
      Unit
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

    OnDestroy {
      releaseWifi()
      pictures.clear() // not recycled by hand: an encode may still be using one
    }
  }

  private fun toBitmap(rgba: ByteArray, width: Int, height: Int): Bitmap {
    if (rgba.size != width * height * 4) {
      throw CodedException("Expected ${width * height * 4} bytes of pixels, got ${rgba.size}")
    }
    return Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888).apply {
      setHasAlpha(false)
      copyPixelsFromBuffer(ByteBuffer.wrap(rgba))
    }
  }

  private fun compress(bitmap: Bitmap, quality: Int, uri: String) {
    val ok = BufferedOutputStream(FileOutputStream(File(URI(uri))), 1 shl 16).use {
      bitmap.compress(Bitmap.CompressFormat.JPEG, quality, it)
    }
    if (!ok) throw CodedException("Android couldn't encode the JPEG")
  }

  private fun releaseWifi() {
    wifiLock?.let { if (it.isHeld) it.release() }
  }
}
