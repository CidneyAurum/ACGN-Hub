package local.acgnhub.mobile

import android.graphics.Color
import android.os.Bundle
import androidx.core.view.WindowCompat
import android.view.View
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.activity.enableEdgeToEdge

class MainActivity : TauriActivity() {
  @Suppress("DEPRECATION")
  override fun onBackPressed() {
    // Legacy navigation keys arrive here directly. AppPlugin disables its callback
    // before calling back into this method when the WebView history is empty.
    if (onBackPressedDispatcher.hasEnabledCallbacks()) {
      onBackPressedDispatcher.onBackPressed()
      return
    }
    // Keep the root Activity alive instead of terminating its Rust event loop
    // while WebView/network worker threads are still running.
    if (isTaskRoot) moveTaskToBack(true) else super.onBackPressed()
  }

  fun applySystemBarTheme(dark: Boolean) {
    val background = if (dark) Color.rgb(16, 16, 22) else Color.rgb(248, 248, 252)
    val content = findViewById<View>(android.R.id.content)
    content.setBackgroundColor(background)
    WindowCompat.getInsetsController(window, content).apply {
      isAppearanceLightStatusBars = !dark
      isAppearanceLightNavigationBars = !dark
    }
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    applySystemBarTheme(true)
    // Older WebViews report zero CSS safe-area insets under Android 15.
    // Keep both the reader controls and text editors inside the usable area.
    val content = findViewById<View>(android.R.id.content)
    ViewCompat.setOnApplyWindowInsetsListener(content) { view, insets ->
      val safe = insets.getInsets(WindowInsetsCompat.Type.systemBars() or
        WindowInsetsCompat.Type.displayCutout() or WindowInsetsCompat.Type.ime())
      view.setPadding(safe.left, safe.top, safe.right, safe.bottom)
      WindowInsetsCompat.CONSUMED
    }
    ViewCompat.requestApplyInsets(content)
  }
}
