package io.github.mtdb.passmesh.ui

import android.content.ClipData
import android.content.ClipDescription
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.os.SystemClock
import android.view.WindowManager
import androidx.core.content.edit
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class ClipboardExpiryTest {
    @Test
    fun sensitiveMarkerReplacementAndRecoveredDeadline() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val context = instrumentation.targetContext
        val activity =
            instrumentation.startActivitySync(
                Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            )
        assertTrue(activity.window.attributes.flags and WindowManager.LayoutParams.FLAG_SECURE != 0)
        instrumentation.waitForIdleSync()
        val applicationInfo = context.packageManager.getApplicationInfo(context.packageName, 0)
        assertEquals(0, applicationInfo.flags and ApplicationInfo.FLAG_ALLOW_BACKUP)

        val clipboard = context.getSystemService(ClipboardManager::class.java)
        val preferences = context.getSharedPreferences("clipboard", Context.MODE_PRIVATE)
        val secret = "synthetic-secret-marker"
        ClipboardExpiry.copy(context, secret, sensitive = true)
        val secretClip = requireNotNull(clipboard.primaryClip)
        assertEquals("passmesh", secretClip.description.label)
        assertTrue(secretClip.description.extras.getBoolean(ClipDescription.EXTRA_IS_SENSITIVE))
        val firstMarker = requireNotNull(secretClip.description.extras.getString(MARKER_KEY))
        assertEquals(firstMarker, preferences.getString("marker", null))
        assertFalse(preferences.all.values.any { it.toString().contains(secret) })

        ClipboardExpiry.copy(context, "passmesh device add passmesh-request:synthetic", false)
        val publicClip = requireNotNull(clipboard.primaryClip)
        val secondMarker = requireNotNull(publicClip.description.extras.getString(MARKER_KEY))
        assertFalse(publicClip.description.extras.getBoolean(ClipDescription.EXTRA_IS_SENSITIVE))
        assertTrue(firstMarker != secondMarker)

        clipboard.setPrimaryClip(ClipData.newPlainText("other-app", "newer-content"))
        preferences.edit { putLong("deadline", System.currentTimeMillis() - 1) }
        ClipboardExpiry.recover(context)
        instrumentation.waitForIdleSync()
        assertEquals("newer-content", clipboard.primaryClip?.getItemAt(0)?.text.toString())
        assertNull(preferences.getString("marker", null))

        ClipboardExpiry.copy(context, secret, sensitive = true)
        preferences.edit { putLong("deadline", System.currentTimeMillis() - 1) }
        ClipboardExpiry.recover(context)
        instrumentation.waitForIdleSync()
        assertNull(clipboard.primaryClip)
        assertNull(preferences.getString("marker", null))

        ClipboardExpiry.copy(context, "synthetic-recreation-marker", sensitive = false)
        preferences.edit { putLong("deadline", System.currentTimeMillis() - 1) }
        activity.runOnUiThread { activity.recreate() }
        instrumentation.waitForIdleSync()
        repeat(50) {
            // Only the check on focus removes the marker. Before it, the clip would be null too.
            if (preferences.getString("marker", null) != null) SystemClock.sleep(100)
        }
        assertNull(preferences.getString("marker", null))
        assertNull(clipboard.primaryClip)
    }

    private companion object {
        const val MARKER_KEY = "io.github.mtdb.passmesh.CLIP_MARKER"
    }
}
