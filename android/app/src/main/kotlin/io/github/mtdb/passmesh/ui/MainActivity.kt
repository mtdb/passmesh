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
    companion object {
        var isVisible: Boolean = false
            private set
    }

    private var secureAndUnlocked by mutableStateOf(false)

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
        isVisible = true
        ClipboardExpiry.recover(this)
        val keyguard = getSystemService(KeyguardManager::class.java)
        secureAndUnlocked = keyguard.isDeviceSecure && !keyguard.isDeviceLocked
    }

    override fun onPause() {
        isVisible = false
        secureAndUnlocked = false
        super.onPause()
    }
}
