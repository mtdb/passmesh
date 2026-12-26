package io.github.mtdb.passmesh.ui

import android.content.Intent
import android.os.Bundle
import android.os.SystemClock
import android.view.autofill.AutofillManager
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import io.github.mtdb.passmesh.autofill.LoginField
import io.github.mtdb.passmesh.autofill.LoginRequest
import io.github.mtdb.passmesh.autofill.filledDataset

/** How long the user has to choose and unlock an entry after tapping the autofill row. */
internal const val FILL_REQUEST_MILLIS = 60_000L

/**
 * Lets the user choose and unlock the entry to fill in the app below. Android opens it when the
 * user taps the autofill row. One request fills at most once, and ends when the screen is left.
 */
class FillActivity : ComponentActivity() {
    private var expiresAt = 0L

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        blockScreenCapture()
        // An overlay of another app must not trick the user into a choice, here or in a dialog.
        window.setHideOverlayWindows(true)
        val request = LoginRequest.readFrom(intent)
        // The result goes to the calling activity, so it must be the app that the request is for.
        if (request == null || callingPackage != request.packageName) {
            finish()
            return
        }
        expiresAt =
            savedInstanceState?.getLong(EXPIRES_AT)
                ?: (SystemClock.elapsedRealtime() + FILL_REQUEST_MILLIS)
        enableEdgeToEdge()
        setContent {
            PassmeshTheme { FillScreen(request, expiresAt) { values -> fill(request, values) } }
        }
    }

    override fun onResume() {
        super.onResume()
        if (!isSecureAndUnlocked()) finish()
    }

    override fun onStop() {
        super.onStop()
        if (!isChangingConfigurations) finish()
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        outState.putLong(EXPIRES_AT, expiresAt)
    }

    private fun fill(request: LoginRequest, values: Map<LoginField, String>) {
        val dataset = filledDataset(this, request, values)
        // Without "ephemeral", Android keeps the values and offers them again without an unlock.
        setResult(
            RESULT_OK,
            Intent()
                .putExtra(AutofillManager.EXTRA_AUTHENTICATION_RESULT, dataset)
                .putExtra(AutofillManager.EXTRA_AUTHENTICATION_RESULT_EPHEMERAL_DATASET, true),
        )
        finish()
    }

    private companion object {
        const val EXPIRES_AT = "expires_at"
    }
}
