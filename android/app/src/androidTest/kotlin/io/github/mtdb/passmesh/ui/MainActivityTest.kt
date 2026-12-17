package io.github.mtdb.passmesh.ui

import android.content.Intent
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class MainActivityTest {
    /** A pause, such as the share sheet or a permission dialog, must not discard the vault UI. */
    @Test
    fun pausingKeepsTheVaultOpen() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val context = instrumentation.targetContext
        val activity =
            instrumentation.startActivitySync(
                Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            ) as MainActivity
        try {
            instrumentation.waitForIdleSync()
            assumeTrue("Needs a secure, unlocked device", activity.secureAndUnlocked)

            instrumentation.runOnMainSync { instrumentation.callActivityOnPause(activity) }
            assertTrue(activity.secureAndUnlocked)
            instrumentation.runOnMainSync { instrumentation.callActivityOnResume(activity) }
            assertTrue(activity.secureAndUnlocked)
        } finally {
            activity.finish()
        }
    }
}
