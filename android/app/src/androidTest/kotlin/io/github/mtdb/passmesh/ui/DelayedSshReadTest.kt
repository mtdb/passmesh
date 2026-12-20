package io.github.mtdb.passmesh.ui

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Intent
import android.os.SystemClock
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import io.github.mtdb.passmesh.core.Reader
import io.github.mtdb.passmesh.keys.CatalogKeyStore
import java.io.File
import java.util.UUID
import java.util.concurrent.TimeUnit
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith

/**
 * A8: a real SSH fetch, delayed by the local server, blocks the Go reader while the user session
 * ends. Every late result must be discarded, the entry must still be downloaded and verified, and
 * SK must not be adopted or reused.
 *
 * Run it against a delayed local SSH vault with `scripts/check-android-delay.sh`. Without
 * `passmesh.ssh.url` the test is skipped.
 */
@RunWith(AndroidJUnit4::class)
class DelayedSshReadTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val context = instrumentation.targetContext
    private val arguments = InstrumentationRegistry.getArguments()

    private val passphrase = "passmesh-test".toByteArray()

    @Test
    fun lateResultsAfterTheSessionEndsAreDiscarded() {
        val url = arguments.getString("passmesh.ssh.url").orEmpty()
        assumeTrue("Requires a delayed local SSH vault", url.isNotEmpty())
        val delayMillis = arguments.getString("passmesh.ssh.delay")?.toLongOrNull() ?: 2_000L
        val id = UUID.randomUUID().toString()
        val aliasPrefix = "passmesh.test.delayed.$id"
        val root = context.noBackupFilesDir.resolve("delayed-ssh-test-$id")
        check(root.mkdirs())
        val activity =
            instrumentation.startActivitySync(
                Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            )
        stageSampleDevice(root, aliasPrefix)
        val home = HomeState(context, root, aliasPrefix)
        try {
            runOnMain { home.initialize() }
            awaitIdle(home)
            assertNull(home.message)

            val master = sampleField("master_fingerprint")
            val host = Reader.probeHost(url)
            val candidate = Reader.manualJoinCode(url, master, host)
            runOnMain { home.join(candidate) }
            awaitIdle(home)
            assertNull(home.message)
            assertNotNull(home.index)

            // Each case starts from a cleared cache, so the entry must be fetched over SSH and the
            // server's delay keeps the Go call blocked while the session ends.
            delayedCase(home, SecretAction.Reveal("password"), delayMillis) {
                assertTrue(home.revealed.isEmpty())
                assertTrue(home.session.isValid().not())
            }
            delayedCase(home, SecretAction.Copy("password"), delayMillis) {
                assertEquals(SENTINEL, clipboardText())
                assertNull(home.unlockFlow.current)
            }
            delayedCase(home, SecretAction.ShowStored, delayMillis) {
                assertNull(home.storedText)
            }
            delayedCase(home, SecretAction.Reveal("otp"), delayMillis) {
                assertNull(home.revealed["otp"])
                // Neither the seed nor a code can be copied from the ended session.
                home.request(SecretAction.Copy("otp"))
                val unlock = home.unlockFlow.current
                assertNotNull("a new unlock is required", unlock)
                assertEquals(UnlockStage.PASSPHRASE, unlock?.stage)
                assertEquals(SENTINEL, clipboardText())
                home.cancelUnlock()
            }
            // SK was not adopted after the lock, so another action needs a fresh passphrase.
            assertNull(home.unlocked)
            assertFalse(home.session.isValid())
        } finally {
            runOnMain { home.lock() }
            home.files.delete()
            root.deleteRecursively()
            activity.finish()
        }
    }

    private fun delayedCase(
        home: HomeState,
        action: SecretAction,
        delayMillis: Long,
        assertDiscarded: () -> Unit,
    ) {
        val path = "dev/github"
        runOnMain { home.clearCache() }
        awaitIdle(home)
        assertNull(home.index)
        runOnMain { home.sync() }
        awaitIdle(home)
        assertNull(home.message)
        val entry = requireNotNull(home.index).entry(path)
        runOnMain {
            home.navigation.selected = entry
            home.checkDownloaded(path)
        }
        awaitCondition("the download indicator") { home.downloaded[path] != null }
        assertEquals(false, home.downloaded[path])

        val clipboard = context.getSystemService(ClipboardManager::class.java)
        clipboard.setPrimaryClip(ClipData.newPlainText("sentinel", SENTINEL))

        val started = SystemClock.elapsedRealtime()
        runOnMain {
            home.request(action)
            assertEquals(UnlockStage.PASSPHRASE, home.unlockFlow.current?.stage)
            home.unlockWithPassphrase(passphrase.copyOf())
        }
        // The unlock is quick and the SSH fetch is delayed, so this lands inside the Go call.
        SystemClock.sleep(delayMillis / 2)
        var busyAtLock = false
        runOnMain {
            busyAtLock = home.busy
            assertEquals(false, home.downloaded[path])
            home.lock()
        }
        assertTrue("the SSH read ended before the session lock", busyAtLock)
        awaitCondition("the delayed read to finish") { home.downloaded[path] == true }
        val elapsed = SystemClock.elapsedRealtime() - started
        assertTrue("the read was not delayed by the server: ${elapsed}ms", elapsed >= delayMillis)
        runOnMain { assertFalse(home.busy) }
        assertNull(home.message)
        runOnMain {
            assertNull(home.unlocked)
            assertNull(home.unlockFlow.current)
            assertEquals(false, home.session.isValid())
            assertDiscarded()
        }
    }

    /** Stages the sample reader's device files, wrapping its CK in this test's Keystore alias. */
    private fun stageSampleDevice(root: File, aliasPrefix: String) {
        val device = File(root, "device")
        check(device.mkdirs())
        write(
            File(device, "device.json"),
            """{"schema":1,"device_id":"${sampleField("reader_id")}","name":"delayed read"}""",
        )
        copyAsset("keys/reader-sk.asc", File(device, "sk.asc"))
        val sshKey = File(device, "ssh_key")
        copyAsset("keys/reader-ssh", sshKey)
        check(sshKey.setReadable(false, false) && sshKey.setWritable(false, false))
        check(sshKey.setReadable(true, true) && sshKey.setWritable(true, true))

        // Unlock the sample's locked CK through the Go core, as the app does for SK.
        val scratch = File(root, "ck-scratch")
        check(scratch.mkdirs())
        copyAsset("keys/reader-ck.asc", File(scratch, "sk.asc"))
        val key = Reader.unlock(scratch.path, passphrase.copyOf())
        val ck =
            try {
                key.serialize()
            } finally {
                key.wipe()
            }
        scratch.deleteRecursively()
        try {
            CatalogKeyStore(File(device, "ck.enc"), "$aliasPrefix.catalog-key").create(ck)
        } finally {
            ck.fill(0)
        }
    }

    private fun sampleField(name: String): String =
        instrumentation.context.assets.open("sample.json").bufferedReader().use {
            JSONObject(it.readText()).getString(name)
        }

    private fun copyAsset(name: String, target: File) {
        instrumentation.context.assets.open(name).use { input ->
            target.outputStream().use { output -> input.copyTo(output) }
        }
    }

    private fun write(file: File, text: String) {
        file.writeText(text)
    }

    private fun clipboardText(): String? =
        context
            .getSystemService(ClipboardManager::class.java)
            .primaryClip
            ?.getItemAt(0)
            ?.text
            ?.toString()

    private fun runOnMain(block: () -> Unit) {
        instrumentation.runOnMainSync(block)
    }

    private fun awaitIdle(home: HomeState) {
        awaitCondition("the operation to finish") { !home.busy }
    }

    private fun awaitCondition(message: String, condition: () -> Boolean) {
        val deadline = SystemClock.uptimeMillis() + TimeUnit.SECONDS.toMillis(40)
        while (SystemClock.uptimeMillis() < deadline) {
            var done = false
            runOnMain { done = condition() }
            if (done) return
            SystemClock.sleep(50)
        }
        throw AssertionError("Timed out waiting for $message")
    }

    private companion object {
        const val SENTINEL = "passmesh-delayed-read-sentinel"
    }
}
