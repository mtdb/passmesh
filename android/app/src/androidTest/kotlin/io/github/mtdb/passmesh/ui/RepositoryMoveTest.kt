package io.github.mtdb.passmesh.ui

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import io.github.mtdb.passmesh.core.Reader
import java.util.UUID
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith

/**
 * A34: a phone without a catalog, whose old repository may be gone, can still open the settings and
 * move. `scripts/check-android-delay.sh` runs it against a local SSH vault.
 */
@RunWith(AndroidJUnit4::class)
class RepositoryMoveTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val context = instrumentation.targetContext

    @Test
    fun aPhoneWithoutACatalogCanMove() {
        val url = InstrumentationRegistry.getArguments().getString("passmesh.ssh.url").orEmpty()
        assumeTrue("Requires a local SSH vault", url.isNotEmpty())
        val id = UUID.randomUUID().toString()
        val aliasPrefix = "passmesh.test.move.$id"
        val root = context.noBackupFilesDir.resolve("move-test-$id")
        check(root.mkdirs())
        SampleDevice.stage(root, aliasPrefix)
        val home = HomeState(context, root, aliasPrefix)
        try {
            run(home) { home.initialize() }
            val host = Reader.probeHost(url)
            val master = SampleDevice.field("master_fingerprint")
            run(home) { home.join(Reader.manualJoinCode(url, master, host)) }
            assertNotNull(home.index)

            run(home) { home.clearCache() }
            assertEquals(HomeRoute.SYNC_REQUIRED, home.route)
            instrumentation.runOnMainSync { home.navigation.settings = SettingsPage.REPOSITORY }
            assertEquals(HomeRoute.SETTINGS, home.route)

            run(home) { home.moveManual(host) }
            assertNull(home.message)
            assertNotNull(home.index)
            assertEquals(HomeRoute.CATALOG, home.route)
        } finally {
            instrumentation.runOnMainSync { home.lock() }
            home.files.delete()
            root.deleteRecursively()
        }
    }

    private fun run(home: HomeState, action: () -> Unit) {
        instrumentation.runOnMainSync(action)
        SampleDevice.awaitIdle(home)
    }
}
