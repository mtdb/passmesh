package io.github.mtdb.passmesh.ui

import android.content.Intent
import android.hardware.biometrics.BiometricManager
import android.hardware.biometrics.BiometricPrompt
import android.os.CancellationSignal
import android.os.SystemClock
import android.security.keystore.UserNotAuthenticatedException
import android.util.Log
import android.view.accessibility.AccessibilityNodeInfo
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import io.github.mtdb.passmesh.R
import io.github.mtdb.passmesh.keys.BiometricUnlockStore
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference
import javax.crypto.Cipher
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class BiometricPromptTest {
    @Test
    fun biometricPromptAuthorizesItsCipherOperation() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        assumeTrue(
            "Interactive biometric prompt test requires an explicit sensor touch",
            InstrumentationRegistry.getArguments().getString("passmesh.biometric.interactive") ==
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
        val store =
            BiometricUnlockStore(
                context.noBackupFilesDir.resolve("prompt-test-$id"),
                "passmesh.test.prompt.$id",
            )
        val completed = CountDownLatch(1)
        val authorizedCipherWorked = AtomicBoolean(false)
        try {
            val cipher = store.prepareSetup()
            activity.runOnUiThread {
                authenticateBiometric(
                    activity,
                    activity.getString(R.string.enable_biometric),
                    cipher,
                ) { outcome ->
                    if (outcome is BiometricOutcome.Authenticated) {
                        authorizedCipherWorked.set(
                            runCatching {
                                    outcome.cipher.doFinal(byteArrayOf(1, 2, 3)).isNotEmpty()
                                }
                                .getOrDefault(false)
                        )
                    }
                    completed.countDown()
                }
            }

            assertTrue("Biometric prompt did not finish", completed.await(60, TimeUnit.SECONDS))
            assertTrue(
                "Biometric did not authorize the cipher operation",
                authorizedCipherWorked.get(),
            )
        } finally {
            store.delete()
            activity.finish()
        }
    }

    @Test
    fun passphraseButtonCancelsBiometricAuthentication() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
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
        val store =
            BiometricUnlockStore(
                context.noBackupFilesDir.resolve("prompt-cancel-test-$id"),
                "passmesh.test.prompt-cancel.$id",
            )
        val completed = CountDownLatch(1)
        val outcome = AtomicReference<BiometricOutcome?>()
        try {
            val cipher = store.prepareSetup()
            activity.runOnUiThread {
                authenticateBiometric(
                    activity,
                    activity.getString(R.string.enable_biometric),
                    cipher,
                ) {
                    outcome.set(it)
                    completed.countDown()
                }
            }

            assertTrue(
                "Passphrase fallback button was unavailable",
                clickPassphraseFallback(instrumentation),
            )
            assertTrue("Fallback did not complete", completed.await(10, TimeUnit.SECONDS))
            assertEquals(BiometricOutcome.UsePassphrase, outcome.get())
        } finally {
            store.delete()
            activity.finish()
        }
    }

    /**
     * A9: the device PIN, confirmed in a credential-only prompt bound to the decryption cipher,
     * cannot authorize the biometric SK copy, while a fingerprint can. The host touches the sensor
     * for the setup and the final unlock, and enters the PIN in between.
     */
    @Test
    fun deviceCredentialCannotAuthorizeBiometricDecryption() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        assumeTrue(
            "Interactive credential test requires sensor touches and PIN entry",
            InstrumentationRegistry.getArguments().getString("passmesh.biometric.credential") ==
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
        val store =
            BiometricUnlockStore(
                context.noBackupFilesDir.resolve("prompt-credential-test-$id"),
                "passmesh.test.prompt-credential.$id",
            )
        val synthetic = ByteArray(32) { (it + 1).toByte() }
        try {
            val setup = awaitBiometric(activity, store.prepareSetup())
            store.saveAfterAuthentication(setup, synthetic.copyOf())

            val credentialCipher = awaitDeviceCredential(activity, store.prepareUnlock())
            if (credentialCipher != null) {
                val error = runCatching {
                    store.unlockAfterAuthentication(credentialCipher)
                }
                    .exceptionOrNull()
                assertNotNull("The device PIN authorized the biometric decryption", error)
                assertTrue(
                    "The decryption failed for another reason: $error",
                    generateSequence(error) { it.cause }
                        .any {
                            it is UserNotAuthenticatedException ||
                                it.message?.contains("Key user not authenticated") == true
                        },
                )
            }

            val unlock = awaitBiometric(activity, store.prepareUnlock())
            assertArrayEquals(synthetic, store.unlockAfterAuthentication(unlock))
        } finally {
            synthetic.fill(0)
            store.delete()
            activity.finish()
        }
    }

    /** Returns the cipher authorized by a fingerprint touch on the app's own prompt. */
    private fun awaitBiometric(activity: MainActivity, cipher: Cipher): Cipher {
        val completed = CountDownLatch(1)
        val outcome = AtomicReference<BiometricOutcome?>()
        activity.runOnUiThread {
            authenticateBiometric(activity, activity.getString(R.string.enable_biometric), cipher) {
                outcome.set(it)
                completed.countDown()
            }
        }
        assertTrue("Biometric prompt did not finish", completed.await(60, TimeUnit.SECONDS))
        val authenticated = outcome.get()
        assertTrue(
            "Biometric prompt failed: $authenticated",
            authenticated is BiometricOutcome.Authenticated,
        )
        return (authenticated as BiometricOutcome.Authenticated).cipher
    }

    /**
     * Opens a prompt that accepts only the device credential for [cipher]. Returns the cipher after
     * the PIN is accepted, or null if the platform refuses to bind the credential to it.
     */
    private fun awaitDeviceCredential(activity: MainActivity, cipher: Cipher): Cipher? {
        val completed = CountDownLatch(1)
        val result = AtomicReference<Cipher?>()
        activity.runOnUiThread {
            try {
                BiometricPrompt.Builder(activity)
                    .setTitle("Device credential only")
                    .setAllowedAuthenticators(BiometricManager.Authenticators.DEVICE_CREDENTIAL)
                    .build()
                    .authenticate(
                        BiometricPrompt.CryptoObject(cipher),
                        CancellationSignal(),
                        activity.mainExecutor,
                        object : BiometricPrompt.AuthenticationCallback() {
                            override fun onAuthenticationSucceeded(
                                authentication: BiometricPrompt.AuthenticationResult
                            ) {
                                Log.i(TAG, "Device credential accepted by the prompt")
                                result.set(authentication.cryptoObject?.cipher ?: cipher)
                                completed.countDown()
                            }

                            override fun onAuthenticationError(code: Int, message: CharSequence) {
                                Log.i(TAG, "Device credential prompt refused: $code")
                                completed.countDown()
                            }
                        },
                    )
            } catch (error: IllegalArgumentException) {
                Log.i(TAG, "Device credential prompt rejected the crypto object", error)
                completed.countDown()
            }
        }
        assertTrue("Credential prompt did not finish", completed.await(60, TimeUnit.SECONDS))
        return result.get()
    }

    private fun clickPassphraseFallback(instrumentation: android.app.Instrumentation): Boolean {
        val automation = instrumentation.uiAutomation
        val deadline = SystemClock.uptimeMillis() + 10_000
        while (SystemClock.uptimeMillis() < deadline) {
            val roots = automation.windows.mapNotNull { it.root }.toMutableList()
            automation.rootInActiveWindow?.let(roots::add)
            val button =
                roots
                    .asSequence()
                    .flatMap {
                        it.findAccessibilityNodeInfosByText("Use passphrase").orEmpty().asSequence()
                    }
                    .firstOrNull()
            var clickable: AccessibilityNodeInfo? = button
            while (clickable != null && !clickable.isClickable) clickable = clickable.parent
            if (clickable?.performAction(AccessibilityNodeInfo.ACTION_CLICK) == true) return true
            automation.waitForIdle(250, 1_000)
        }
        return false
    }

    private companion object {
        const val TAG = "PassmeshA9"
    }
}
