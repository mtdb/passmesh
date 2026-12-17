package io.github.mtdb.passmesh.ui

import android.app.Activity
import android.content.DialogInterface
import android.hardware.biometrics.BiometricManager
import android.hardware.biometrics.BiometricPrompt
import android.os.CancellationSignal
import io.github.mtdb.passmesh.R
import javax.crypto.Cipher

internal sealed interface BiometricOutcome {
    data class Authenticated(val cipher: Cipher) : BiometricOutcome

    data object UsePassphrase : BiometricOutcome

    data object Cancelled : BiometricOutcome

    data object Unavailable : BiometricOutcome
}

/**
 * The stable callback code for the negative button. Newer SDKs no longer expose the constant, but
 * some platform versions also deliver this code after [BiometricPrompt.Builder.setNegativeButton].
 */
internal const val NEGATIVE_BUTTON_ERROR_CODE = 13

/** The platform reports the passphrase button separately from cancellation and other errors. */
internal fun biometricErrorOutcome(errorCode: Int): BiometricOutcome =
    when (errorCode) {
        NEGATIVE_BUTTON_ERROR_CODE -> BiometricOutcome.UsePassphrase
        BiometricPrompt.BIOMETRIC_ERROR_USER_CANCELED,
        BiometricPrompt.BIOMETRIC_ERROR_CANCELED -> BiometricOutcome.Cancelled
        else -> BiometricOutcome.Unavailable
    }

/**
 * Authenticates the cipher operation itself with a strong platform biometric. It needs the
 * foreground [activity], never the application context, and returns a function that cancels the
 * active prompt.
 */
internal fun authenticateBiometric(
    activity: Activity,
    title: String,
    cipher: Cipher,
    onResult: (BiometricOutcome) -> Unit,
): () -> Unit {
    val cancellation = CancellationSignal()
    var finished = false
    fun finish(outcome: BiometricOutcome) {
        if (finished) return
        finished = true
        onResult(outcome)
    }
    try {
        val prompt =
            BiometricPrompt.Builder(activity)
                .setTitle(title)
                .setSubtitle(activity.getString(R.string.biometric_subtitle))
                .setNegativeButton(
                    activity.getString(R.string.use_passphrase),
                    activity.mainExecutor,
                    DialogInterface.OnClickListener { _, _ ->
                        finish(BiometricOutcome.UsePassphrase)
                    },
                )
                .setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_STRONG)
                .build()
        prompt.authenticate(
            BiometricPrompt.CryptoObject(cipher),
            cancellation,
            activity.mainExecutor,
            object : BiometricPrompt.AuthenticationCallback() {
                override fun onAuthenticationSucceeded(
                    result: BiometricPrompt.AuthenticationResult
                ) {
                    val authenticated = result.cryptoObject?.cipher
                    finish(
                        if (authenticated == null) BiometricOutcome.Unavailable
                        else BiometricOutcome.Authenticated(authenticated)
                    )
                }

                override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
                    finish(biometricErrorOutcome(errorCode))
                }
            },
        )
    } catch (_: Exception) {
        finish(BiometricOutcome.Unavailable)
    }
    return { if (!finished) cancellation.cancel() }
}
