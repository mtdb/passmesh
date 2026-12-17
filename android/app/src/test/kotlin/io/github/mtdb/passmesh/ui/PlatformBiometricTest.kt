package io.github.mtdb.passmesh.ui

import android.hardware.biometrics.BiometricPrompt
import org.junit.Assert.assertSame
import org.junit.Test

class PlatformBiometricTest {
    @Test
    fun thePassphraseButtonIsDistinctFromCancellationAndErrors() {
        assertSame(
            BiometricOutcome.UsePassphrase,
            biometricErrorOutcome(NEGATIVE_BUTTON_ERROR_CODE),
        )
        assertSame(
            BiometricOutcome.Cancelled,
            biometricErrorOutcome(BiometricPrompt.BIOMETRIC_ERROR_USER_CANCELED),
        )
        assertSame(
            BiometricOutcome.Cancelled,
            biometricErrorOutcome(BiometricPrompt.BIOMETRIC_ERROR_CANCELED),
        )
        assertSame(
            BiometricOutcome.Unavailable,
            biometricErrorOutcome(BiometricPrompt.BIOMETRIC_ERROR_LOCKOUT),
        )
        assertSame(
            BiometricOutcome.Unavailable,
            biometricErrorOutcome(BiometricPrompt.BIOMETRIC_ERROR_TIMEOUT),
        )
    }
}
