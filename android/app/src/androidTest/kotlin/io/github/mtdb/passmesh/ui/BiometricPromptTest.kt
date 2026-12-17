package io.github.mtdb.passmesh.ui

import android.content.Intent
import android.hardware.biometrics.BiometricManager
import android.os.SystemClock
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
import org.junit.Assert.assertEquals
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
}
