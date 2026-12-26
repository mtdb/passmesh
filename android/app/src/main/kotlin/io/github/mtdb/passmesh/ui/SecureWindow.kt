package io.github.mtdb.passmesh.ui

import android.app.Activity
import android.app.KeyguardManager
import android.view.WindowManager

/** Blocks screenshots, screen recording and recent apps previews. */
internal fun Activity.blockScreenCapture() =
    window.setFlags(WindowManager.LayoutParams.FLAG_SECURE, WindowManager.LayoutParams.FLAG_SECURE)

/** Whether the device has a secure screen lock and is unlocked now. */
internal fun Activity.isSecureAndUnlocked(): Boolean {
    val keyguard = getSystemService(KeyguardManager::class.java)
    return keyguard.isDeviceSecure && !keyguard.isDeviceLocked
}
