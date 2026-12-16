package io.github.mtdb.passmesh.ui

import android.content.ClipData
import android.content.ClipDescription
import android.content.ClipboardManager
import android.content.Context
import android.os.Handler
import android.os.Looper
import android.os.PersistableBundle
import androidx.core.content.edit
import java.util.UUID

/** Copies one transient value and clears it after 30 seconds if it is still our clip. */
object ClipboardExpiry {
    private const val MARKER_KEY = "io.github.mtdb.passmesh.CLIP_MARKER"
    private const val LABEL = "passmesh"
    private const val EXPIRY_MILLIS = 30_000L
    private const val PREFERENCES = "clipboard"
    private const val PREF_MARKER = "marker"
    private const val PREF_DEADLINE = "deadline"
    private val handler = Handler(Looper.getMainLooper())
    private var scheduled: Runnable? = null

    fun copy(context: Context, value: String, sensitive: Boolean) {
        val app = context.applicationContext
        val marker = UUID.randomUUID().toString()
        val deadline = System.currentTimeMillis() + EXPIRY_MILLIS
        val clip = ClipData.newPlainText(LABEL, value)
        val extras =
            PersistableBundle().apply {
                putString(MARKER_KEY, marker)
                if (sensitive) putBoolean(ClipDescription.EXTRA_IS_SENSITIVE, true)
            }
        clip.description.extras = extras
        app.getSystemService(ClipboardManager::class.java).setPrimaryClip(clip)
        app.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE).edit {
            putString(PREF_MARKER, marker)
            putLong(PREF_DEADLINE, deadline)
        }
        schedule(app, marker, deadline)
    }

    /** Restarts an outstanding deadline after process recreation without retaining clip content. */
    fun recover(context: Context) {
        val app = context.applicationContext
        val preferences = app.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE)
        val marker = preferences.getString(PREF_MARKER, null) ?: return
        val deadline = preferences.getLong(PREF_DEADLINE, 0)
        schedule(app, marker, deadline)
    }

    private fun schedule(context: Context, marker: String, deadline: Long) {
        scheduled?.let(handler::removeCallbacks)
        val remaining = (deadline - System.currentTimeMillis()).coerceAtLeast(0)
        val task = Runnable { clearIfCurrent(context, marker) }
        scheduled = task
        handler.postDelayed(task, remaining)
    }

    private fun clearIfCurrent(context: Context, marker: String) {
        val preferences = context.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE)
        if (preferences.getString(PREF_MARKER, null) != marker) return

        val clipboard = context.getSystemService(ClipboardManager::class.java)
        if (MainActivity.isVisible) {
            val currentMarker = clipboard.primaryClipDescription?.extras?.getString(MARKER_KEY)
            if (currentMarker != marker) {
                clearDeadline(preferences, marker)
                return
            }
        }

        clipboard.clearPrimaryClip()
        clearDeadline(preferences, marker)
    }

    private fun clearDeadline(
        preferences: android.content.SharedPreferences,
        marker: String,
    ) {
        if (preferences.getString(PREF_MARKER, null) == marker) {
            preferences.edit {
                remove(PREF_MARKER)
                remove(PREF_DEADLINE)
            }
        }
        scheduled?.let(handler::removeCallbacks)
        scheduled = null
    }
}
