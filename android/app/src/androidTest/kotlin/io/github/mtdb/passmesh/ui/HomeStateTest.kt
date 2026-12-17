package io.github.mtdb.passmesh.ui

import android.os.SystemClock
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.util.UUID
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.fail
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
                home.enroll("Synthetic phone", "synthetic", "synthetic passphrase".toByteArray())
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

    private fun awaitIdle(home: HomeState) {
        repeat(600) {
            var busy = true
            instrumentation.runOnMainSync { busy = home.busy }
            if (!busy) return
            SystemClock.sleep(50)
        }
        fail("The operation did not finish")
    }
}
