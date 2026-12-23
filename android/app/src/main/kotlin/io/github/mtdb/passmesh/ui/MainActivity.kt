package io.github.mtdb.passmesh.ui

import android.app.KeyguardManager
import android.content.Intent
import android.os.Bundle
import android.provider.Settings
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue

class MainActivity : ComponentActivity() {
    /**
     * Checked on each resume. A pause, such as the share sheet or a permission dialog, keeps the
     * vault's state; SK is locked when the app stops (HomeScreen).
     */
    internal var secureAndUnlocked by mutableStateOf(false)
        private set

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // Blocks screenshots, screen recording and recent apps previews.
        window.setFlags(
            WindowManager.LayoutParams.FLAG_SECURE,
            WindowManager.LayoutParams.FLAG_SECURE,
        )
        enableEdgeToEdge()
        setContent {
            PassmeshTheme {
                if (secureAndUnlocked) HomeScreen()
                else ScreenLockRequired { startActivity(Intent(Settings.ACTION_SECURITY_SETTINGS)) }
            }
        }
    }

    override fun onResume() {
        super.onResume()
        val keyguard = getSystemService(KeyguardManager::class.java)
        secureAndUnlocked = keyguard.isDeviceSecure && !keyguard.isDeviceLocked
    }

    /** Android lets only a focused app check whether the clipboard still holds its clip. */
    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) ClipboardExpiry.recover(this)
    }
}
