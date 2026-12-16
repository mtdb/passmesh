package io.github.mtdb.passmesh.ui

import android.app.Activity
import android.content.Context
import android.content.DialogInterface
import android.hardware.biometrics.BiometricManager
import android.hardware.biometrics.BiometricPrompt
import android.os.CancellationSignal
import io.github.mtdb.passmesh.R
import javax.crypto.Cipher

/** Authenticates the cipher operation itself with a strong platform biometric. */
fun authenticateBiometric(
    context: Context,
    title: String,
    cipher: Cipher,
    onAuthenticated: (Cipher) -> Unit,
    onFailure: () -> Unit,
) {
    val activity =
        context as? Activity
            ?: run {
                onFailure()
                return
            }
    try {
        val prompt =
            BiometricPrompt.Builder(activity)
                .setTitle(title)
                .setSubtitle(activity.getString(R.string.biometric_subtitle))
                .setNegativeButton(
                    activity.getString(R.string.use_passphrase),
                    activity.mainExecutor,
                    DialogInterface.OnClickListener { _, _ -> onFailure() },
                )
                .setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_STRONG)
                .build()
        prompt.authenticate(
            BiometricPrompt.CryptoObject(cipher),
            CancellationSignal(),
            activity.mainExecutor,
            object : BiometricPrompt.AuthenticationCallback() {
                override fun onAuthenticationSucceeded(
                    result: BiometricPrompt.AuthenticationResult
                ) {
                    result.cryptoObject?.cipher?.let(onAuthenticated) ?: onFailure()
                }

                override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
                    onFailure()
                }
            },
        )
    } catch (_: Exception) {
        onFailure()
    }
}
