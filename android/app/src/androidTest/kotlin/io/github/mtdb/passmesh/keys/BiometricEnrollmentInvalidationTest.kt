package io.github.mtdb.passmesh.keys

import android.content.Intent
import android.hardware.biometrics.BiometricManager
import android.provider.Settings
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import io.github.mtdb.passmesh.R
import io.github.mtdb.passmesh.ui.BiometricOutcome
import io.github.mtdb.passmesh.ui.MainActivity
import io.github.mtdb.passmesh.ui.authenticateBiometric
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class BiometricEnrollmentInvalidationTest {
    @Test
    fun addingFingerprintInvalidatesCopyAndAllowsNewSetup() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        assumeTrue(
            "Interactive test requires explicit biometric enrollment",
            InstrumentationRegistry.getArguments().getString("passmesh.biometric.invalidation") ==
                "true",
        )
        val context = instrumentation.targetContext
        assumeTrue(
            context
                .getSystemService(BiometricManager::class.java)
                .canAuthenticate(BiometricManager.Authenticators.BIOMETRIC_STRONG) ==
                BiometricManager.BIOMETRIC_SUCCESS
        )

        val activity =
            instrumentation.startActivitySync(
                Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            ) as MainActivity
        val id = UUID.randomUUID().toString()
        val alias = "passmesh.test.biometric.invalidation.$id"
        val store =
            BiometricUnlockStore(context.noBackupFilesDir.resolve("invalidation-test-$id"), alias)
        val serializedKey = ByteArray(32) { (it + 1).toByte() }
        val setupFinished = CountDownLatch(1)
        val copySaved = AtomicBoolean(false)
        try {
            val setupCipher = store.prepareSetup()
            activity.runOnUiThread {
                authenticateBiometric(
                    activity,
                    activity.getString(R.string.enable_biometric),
                    setupCipher,
                ) { outcome ->
                    if (outcome is BiometricOutcome.Authenticated) {
                        copySaved.set(
                            runCatching {
                                store.saveAfterAuthentication(outcome.cipher, serializedKey)
                            }
                                .isSuccess
                        )
                    }
                    serializedKey.fill(0)
                    setupFinished.countDown()
                }
            }
            assertTrue(
                "Initial biometric setup did not finish",
                setupFinished.await(60, TimeUnit.SECONDS),
            )
            assertTrue("Encrypted synthetic key was not saved", copySaved.get())
            assertTrue(store.hasCopy())

            // The tester adds a fingerprint from the security settings. ACTION_BIOMETRIC_ENROLL
            // cannot do it: Settings closes it at once when a biometric is already enrolled.
            // Settings gets its own task, so later tests can still bring up MainActivity.
            activity.runOnUiThread {
                activity.startActivity(
                    Intent(Settings.ACTION_SECURITY_SETTINGS)
                        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                )
            }

            val invalidationDeadline = android.os.SystemClock.uptimeMillis() + 180_000
            var invalidationObserved = false
            while (
                !invalidationObserved &&
                    android.os.SystemClock.uptimeMillis() < invalidationDeadline
            ) {
                invalidationObserved = keyPermanentlyInvalidated(store)
                if (!invalidationObserved) Thread.sleep(500)
            }
            assertTrue(
                "Second fingerprint enrollment did not invalidate the test key",
                invalidationObserved,
            )

            store.delete()
            assertFalse(store.hasCopy())
            assertNotNull(
                "Passphrase-based re-enrollment could not create a replacement key",
                store.prepareSetup(),
            )
        } finally {
            serializedKey.fill(0)
            store.delete()
            activity.finish()
        }
    }

    private fun keyPermanentlyInvalidated(store: BiometricUnlockStore): Boolean {
        if (!store.hasCopy()) return true
        val error =
            runCatching { store.unlockAfterAuthentication(store.prepareUnlock()) }.exceptionOrNull()
                ?: return false
        return generateSequence(error as Throwable?) { it.cause }
            .any {
                it is android.security.keystore.KeyPermanentlyInvalidatedException ||
                    it.message?.contains("key permanently invalidated", ignoreCase = true) == true
            }
    }
}
