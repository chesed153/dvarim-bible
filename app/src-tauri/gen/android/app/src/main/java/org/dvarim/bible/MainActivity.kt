package org.dvarim.bible

import android.content.ContentValues
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.provider.MediaStore
import android.system.Os
import android.util.Base64
import android.view.View
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge
import androidx.core.content.FileProvider
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.concurrent.thread
import org.json.JSONObject

class MainActivity : TauriActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    // 성경 자료 묶음이 든 APK 의 자리를 Rust 쪽에 알려 준다(첫 실행 때 여기서 풀어 낸다).
    try { Os.setenv("DVARIM_APK", applicationInfo.sourceDir, true) } catch (_: Exception) {}
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    // 상태 줄·아래 제스처 줄·카메라 구멍·화면 자판만큼 화면을 안쪽으로 들인다.
    // (웹 화면의 env(safe-area-inset-*) 값은 기기마다 믿을 수 없어 여기서 한 번에 처리한다)
    val content = findViewById<View>(android.R.id.content)
    ViewCompat.setOnApplyWindowInsetsListener(content) { v, insets ->
      val b = insets.getInsets(
        WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout() or WindowInsetsCompat.Type.ime()
      )
      v.setPadding(b.left, b.top, b.right, b.bottom)
      WindowInsetsCompat.CONSUMED
    }
  }

  // 화면(app.js)이 window.DvarimAndroid 로 부르는 기능: 발표 때 전체 화면, 슬라이드 그림을 사진 폴더에 저장
  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    web = webView
    webView.addJavascriptInterface(Bridge(), "DvarimAndroid")
  }

  // ── 온라인 업데이트 ──
  // 안내문과 새 apk 를 받아 오는 일만 여기서 한다. 안내문의 서명은 Rust(update_verify)가 확인하고,
  // 받은 apk 가 진짜인지는 안드로이드가 한 번 더 본다(같은 서명 열쇠로 만든 apk 만 덮어 설치된다).
  private var web: WebView? = null
  private val updBusy = AtomicBoolean(false)

  /** 화면(app.js)의 window.updAndroid(kind, data) 를 부른다. */
  private fun tell(kind: String, data: String) {
    runOnUiThread {
      try { web?.evaluateJavascript("window.updAndroid&&window.updAndroid(${JSONObject.quote(kind)},${JSONObject.quote(data)})", null) } catch (_: Exception) {}
    }
  }

  /** https 주소만 연다. 다른 https 주소로 넘겨 주는 것(GitHub 의 파일 창고)은 따라간다. */
  private fun open(url: String): HttpURLConnection {
    if (!url.startsWith("https://")) throw IOException("주소가 올바르지 않습니다")
    val c = URL(url).openConnection() as HttpURLConnection
    c.connectTimeout = 15000
    c.readTimeout = 30000
    c.instanceFollowRedirects = true
    c.setRequestProperty("User-Agent", "dvarim-update")
    return c
  }

  inner class Bridge {
    /** 안내문(latest.json)을 받아 "manifest" 로 넘긴다. 아직 없으면 "none", 못 받으면 "error". */
    @JavascriptInterface
    fun updFetch(url: String) {
      thread {
        try {
          val c = open(url)
          try {
            when (val code = c.responseCode) {
              200 -> {
                val max = 64 * 1024
                val out = java.io.ByteArrayOutputStream()
                c.inputStream.use { s ->
                  val buf = ByteArray(8192)
                  while (out.size() <= max) { val n = s.read(buf); if (n < 0) break; out.write(buf, 0, n) }
                }
                if (out.size() > max) tell("error", "업데이트 안내문이 너무 큽니다") else tell("manifest", out.toString("UTF-8"))
              }
              404 -> tell("none", "")
              else -> tell("error", "업데이트 안내문을 받지 못했습니다(서버 응답 $code)")
            }
          } finally { c.disconnect() }
        } catch (e: Exception) { tell("error", "인터넷에 연결하지 못했습니다") }
      }
    }

    /** 새 apk 를 받아 크기와 지문(sha256)을 확인한 뒤 설치 화면을 띄운다. 진행은 "progress"(받은 양/전체), 끝은 "ready", 실패는 "error". */
    @JavascriptInterface
    fun updInstall(url: String, sha256: String, size: Double) {
      val total = size.toLong()
      if (total <= 0 || total > 300L * 1024 * 1024) { tell("error", "업데이트 파일 정보가 올바르지 않습니다"); return }
      if (!updBusy.compareAndSet(false, true)) { tell("error", "이미 업데이트를 내려받고 있습니다"); return }
      thread {
        val dir = File(cacheDir, "update")
        val f = File(dir, "dvarim-update.apk")
        try {
          dir.mkdirs()
          f.delete()
          val md = MessageDigest.getInstance("SHA-256")
          var got = 0L
          var shown = 0L
          val c = open(url)
          try {
            val code = c.responseCode
            if (code != 200) throw IOException("업데이트 파일을 받지 못했습니다(서버 응답 $code)")
            c.inputStream.use { s ->
              f.outputStream().use { o ->
                val buf = ByteArray(64 * 1024)
                while (true) {
                  val n = s.read(buf)
                  if (n < 0) break
                  got += n
                  if (got > total) break
                  md.update(buf, 0, n)
                  o.write(buf, 0, n)
                  if (got == total || got - shown >= maxOf(total / 100, 1L)) { shown = got; tell("progress", "$got/$total") }
                }
              }
            }
          } finally { c.disconnect() }
          if (got != total) throw IOException("내려받은 파일의 크기가 안내문과 다릅니다")
          val hex = md.digest().joinToString("") { "%02x".format(it) }
          if (!hex.equals(sha256, ignoreCase = true)) throw IOException("내려받은 파일이 안내문과 다릅니다(지문 불일치)")
          val uri = FileProvider.getUriForFile(this@MainActivity, "$packageName.fileprovider", f)
          val i = Intent(Intent.ACTION_VIEW)
            .setDataAndType(uri, "application/vnd.android.package-archive")
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
          runOnUiThread {
            try { startActivity(i); tell("ready", "") } catch (e: Exception) { tell("error", "설치 화면을 열지 못했습니다") }
          }
        } catch (e: IOException) {
          f.delete()
          val m = e.message ?: ""
          tell("error", if (m.any { it in '가'..'힣' }) m else "내려받다가 연결이 끊겼습니다")
        } catch (e: Exception) {
          f.delete()
          tell("error", "업데이트를 내려받지 못했습니다")
        } finally { updBusy.set(false) }
      }
    }

    /** 발표 중: 상태 줄과 아래 줄을 감추고 화면이 꺼지지 않게 한다. 끝나면 되돌린다. */
    @JavascriptInterface
    fun fullscreen(on: Boolean) {
      runOnUiThread {
        try {
          val c = WindowCompat.getInsetsController(window, window.decorView)
          if (on) {
            c.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            c.hide(WindowInsetsCompat.Type.systemBars())
            window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
          } else {
            c.show(WindowInsetsCompat.Type.systemBars())
            window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
          }
        } catch (_: Exception) {}
      }
    }

    /** 그림(base64)을 사진/드바림 프레젠테이션 에 저장한다. "ok:자리" 또는 "err:까닭" 을 돌려준다. */
    @JavascriptInterface
    fun saveImage(name: String, data: String): String {
      if (Build.VERSION.SDK_INT < 29) return "err:안드로이드 10 이상에서만 그림을 저장할 수 있습니다"
      val safe = name.replace(Regex("[\\\\/:*?\"<>|\\u0000-\\u001f]"), "_").trim().take(120)
      val lower = safe.lowercase()
      val mime = when {
        lower.endsWith(".png") -> "image/png"
        lower.endsWith(".jpg") || lower.endsWith(".jpeg") -> "image/jpeg"
        else -> return "err:그림 파일 이름이 아닙니다"
      }
      val folder = Environment.DIRECTORY_PICTURES + "/드바림 프레젠테이션"
      val cr = contentResolver
      var uri: android.net.Uri? = null
      return try {
        val bytes = Base64.decode(data, Base64.DEFAULT)
        val v = ContentValues().apply {
          put(MediaStore.MediaColumns.DISPLAY_NAME, safe)
          put(MediaStore.MediaColumns.MIME_TYPE, mime)
          put(MediaStore.MediaColumns.RELATIVE_PATH, folder)
          put(MediaStore.MediaColumns.IS_PENDING, 1)
        }
        uri = cr.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, v) ?: return "err:저장할 자리를 만들지 못했습니다"
        (cr.openOutputStream(uri) ?: throw java.io.IOException("파일을 열지 못했습니다")).use { it.write(bytes) }
        cr.update(uri, ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) }, null, null)
        "ok:사진/드바림 프레젠테이션/$safe"
      } catch (e: Exception) {
        try { uri?.let { cr.delete(it, null, null) } } catch (_: Exception) {}
        "err:" + (e.message ?: "저장하지 못했습니다")
      }
    }
  }
}
