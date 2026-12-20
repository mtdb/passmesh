package io.github.mtdb.passmesh.ui

import android.content.Intent
import android.hardware.biometrics.BiometricManager
import android.os.SystemClock
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import java.security.KeyStore
import java.util.UUID
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith

/** HomeState against a synthetic device in its own directory and Keystore aliases. */
@RunWith(AndroidJUnit4::class)
class HomeStateTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val context = instrumentation.targetContext

    @Test
    fun enrollmentReadsTheGroupAndANewOperationClearsTheLastError() {
        val id = UUID.randomUUID().toString()
        val root = context.noBackupFilesDir.resolve("home-state-test-$id")
        check(root.mkdirs())
        val home = HomeState(context, root, "passmesh.test.home.$id")
        try {
            instrumentation.runOnMainSync {
                home.enroll(
                    "Synthetic phone",
                    "synthetic",
                    "read",
                    "synthetic passphrase".toByteArray(),
                )
            }
            awaitIdle(home)
            assertNull(home.message)
            assertEquals("synthetic", home.accessGroup)
            assertNotNull(home.request)

            // A pending device has not joined a vault, so it cannot sync.
            instrumentation.runOnMainSync { home.sync() }
            awaitIdle(home)
            assertNotNull(home.message)

            instrumentation.runOnMainSync { home.disableBiometric() }
            awaitIdle(home)
            assertNull(home.message)
        } finally {
            home.biometricStore.delete()
            home.files.delete()
            root.deleteRecursively()
        }
    }

    @Test
    fun aRejectedJoinCodeShowsAnErrorAndNoCandidate() {
        val id = UUID.randomUUID().toString()
        val root = context.noBackupFilesDir.resolve("home-state-test-$id")
        check(root.mkdirs())
        val home = HomeState(context, root, "passmesh.test.home.$id")
        var candidates = 0
        try {
            instrumentation.runOnMainSync {
                home.readJoinCode("passmesh-join:not-a-code") { candidates++ }
            }
            awaitIdle(home)
            assertNotNull(home.message)
            assertEquals(0, candidates)
        } finally {
            root.deleteRecursively()
        }
    }

    /**
     * A9: enabling biometric unlock after a sensor touch creates the Keystore key and the encrypted
     * SK copy, and disabling it removes both while the device's CK key stays.
     */
    @Test
    fun disablingBiometricUnlockRemovesItsKeyAndCopy() {
        assumeTrue(
            "Interactive biometric test requires an explicit sensor touch",
            InstrumentationRegistry.getArguments().getString("passmesh.biometric.interactive") ==
                "true",
        )
        assumeTrue(
            context
                .getSystemService(BiometricManager::class.java)
                .canAuthenticate(BiometricManager.Authenticators.BIOMETRIC_STRONG) ==
                BiometricManager.BIOMETRIC_SUCCESS
        )
        val id = UUID.randomUUID().toString()
        val prefix = "passmesh.test.home.$id"
        val root = context.noBackupFilesDir.resolve("home-state-test-$id")
        check(root.mkdirs())
        val home = HomeState(context, root, prefix)
        val copy = File(home.files.directory, "sk.biometric")
        val activity =
            instrumentation.startActivitySync(
                Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            ) as MainActivity
        try {
            instrumentation.runOnMainSync {
                home.enroll(
                    "Synthetic phone",
                    "synthetic",
                    "read",
                    "synthetic passphrase".toByteArray(),
                )
            }
            awaitIdle(home)
            assertNull(home.message)

            instrumentation.runOnMainSync {
                home.enableBiometric(activity, "synthetic passphrase".toByteArray())
            }
            awaitIdle(home, timeoutMillis = 60_000)
            assertNull(home.message)
            assertTrue("Biometric unlock was not enabled", home.biometricEnabled)
            assertTrue(keyStore().containsAlias("$prefix.sk-biometric"))
            assertTrue(copy.isFile)

            instrumentation.runOnMainSync { home.disableBiometric() }
            awaitIdle(home)
            assertNull(home.message)
            assertFalse(home.biometricEnabled)
            assertFalse(home.biometricStore.hasCopy())
            assertFalse(keyStore().containsAlias("$prefix.sk-biometric"))
            assertFalse(copy.exists())
            assertTrue(keyStore().containsAlias("$prefix.catalog-key"))
        } finally {
            home.biometricStore.delete()
            home.files.delete()
            root.deleteRecursively()
            activity.finish()
        }
    }

    private fun keyStore(): KeyStore = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

    private fun awaitIdle(home: HomeState, timeoutMillis: Long = 30_000) {
        repeat((timeoutMillis / 50).toInt()) {
            var busy = true
            instrumentation.runOnMainSync { busy = home.busy }
            if (!busy) return
            SystemClock.sleep(50)
        }
        fail("The operation did not finish")
    }
}
