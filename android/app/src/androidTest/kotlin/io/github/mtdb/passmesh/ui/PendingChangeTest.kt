package io.github.mtdb.passmesh.ui

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import io.github.mtdb.passmesh.core.CatalogEntry
import io.github.mtdb.passmesh.core.NOTE_FIELD
import io.github.mtdb.passmesh.core.PendingState
import io.github.mtdb.passmesh.core.Reader
import java.io.File
import java.util.UUID
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith

/**
 * A writer reads its own change before the master applies it, and its values clear on lock and at a
 * retention of `0`, and are in no unencrypted file.
 *
 * `scripts/check-android-delay.sh` runs it against a local SSH vault. Without `passmesh.ssh.url`
 * the test is skipped.
 */
@RunWith(AndroidJUnit4::class)
class PendingChangeTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val context = instrumentation.targetContext

    @Test
    fun aLocalVersionIsUsableAndItsValuesClear() {
        val url = InstrumentationRegistry.getArguments().getString("passmesh.ssh.url").orEmpty()
        assumeTrue("Requires a local SSH vault with a writer", url.isNotEmpty())
        val id = UUID.randomUUID().toString()
        val prefix = "passmesh.test.pending.$id"
        val root = context.noBackupFilesDir.resolve("pending-test-$id")
        check(root.mkdirs())
        SampleDevice.stage(root, prefix)
        var home = HomeState(context, root, prefix)
        val retention = home.retentionMillis
        try {
            onMain { home.initialize() }
            SampleDevice.awaitIdle(home)
            val master = SampleDevice.field("master_fingerprint")
            val candidate = Reader.manualJoinCode(url, master, Reader.probeHost(url))
            onMain { home.join(candidate) }
            SampleDevice.awaitIdle(home)
            assertNull(home.message)
            SampleDevice.awaitCondition("write access") { home.accessLevel == "write" }

            onMain {
                home.startCreate()
                val draft = home.editor
                assertNotNull(draft)
                home.background()
                assertTrue(home.editorHidden)
                assertNull(home.unlocked)
                home.foreground()
                assertFalse(home.editorHidden)
                assertEquals(draft, home.editor)
                home.lock()
                assertNull(home.editor)
            }

            onMain {
                home.changeRetention(DEFAULT_RETENTION_MILLIS)
                home.startCreate()
                home.saveEditor(PATH, "$SENTINEL\nusername: someone\n---\n$NOTE")
                home.unlockWithPassphrase(SampleDevice.passphrase())
            }
            SampleDevice.awaitCondition("the saved change") { home.pendingChanges.size == 1 }
            assertNull(home.editor)
            assertEquals(PendingState.WAITING, home.pendingChanges.single().state)
            val entry = localEntry(home)

            // The key is still unlocked, so the value appears at once, and a lock clears it.
            onMain {
                home.navigation.selected = entry
                home.request(SecretAction.Reveal("password"))
            }
            SampleDevice.awaitCondition("the local value") { home.revealed.isNotEmpty() }
            assertTrue(entry.contents.hasNote)
            onMain { home.request(SecretAction.Reveal(NOTE_FIELD)) }
            SampleDevice.awaitCondition("the note") { NOTE_FIELD in home.revealed }
            onMain {
                assertEquals(SENTINEL, home.revealed.getValue("password").text(0))
                assertEquals(NOTE, home.revealed.getValue(NOTE_FIELD).text(0))
                home.request(SecretAction.ShowStored)
            }
            SampleDevice.awaitCondition("the stored text") { home.storedText != null }
            onMain {
                assertTrue(home.storedText.orEmpty().startsWith(SENTINEL))
                assertNotNull(home.unlocked)
                home.startCreate()
                val draft = home.editor
                home.background()
                assertNull(home.unlocked)
                assertTrue(home.revealed.isEmpty())
                assertNull(home.storedText)
                home.foreground()
                assertEquals(draft, home.editor)
                home.lock()
                assertCleared(home)
                assertNull(home.editor)
            }
            assertNoPlaintext(root)

            // At a retention of 0 the key is not kept, and the next action asks for it again.
            onMain {
                home.changeRetention(0)
                home.request(SecretAction.Reveal("password"))
                home.unlockWithPassphrase(SampleDevice.passphrase())
            }
            SampleDevice.awaitCondition("the value without retention") {
                home.revealed.isNotEmpty()
            }
            onMain {
                assertNull(home.unlocked)
                home.request(SecretAction.ShowStored)
                assertNotNull(home.unlockFlow.current)
                home.lock()
                assertCleared(home)
            }

            // The change survives a restart and clearing the cache.
            home = HomeState(context, root, prefix)
            onMain { home.initialize() }
            SampleDevice.awaitIdle(home)
            assertEquals(entry, localEntry(home))
            onMain { home.clearCache() }
            SampleDevice.awaitIdle(home)
            assertEquals(1, home.pendingChanges.size)
            assertNull(home.index)
            onMain { home.sync() }
            SampleDevice.awaitIdle(home)
            assertEquals(entry, localEntry(home))
        } finally {
            onMain {
                home.lock()
                home.changeRetention(retention)
            }
            home.files.delete()
            root.deleteRecursively()
        }
    }

    private fun localEntry(home: HomeState): CatalogEntry {
        val entry = checkNotNull(checkNotNull(home.index).entry(PATH))
        assertNotNull(entry.localChange)
        return entry
    }

    private fun assertCleared(home: HomeState) {
        assertNull(home.unlocked)
        assertNull(home.storedText)
        assertTrue(home.revealed.isEmpty())
    }

    private fun assertNoPlaintext(root: File) {
        val files = root.walkTopDown().filter(File::isFile).toList()
        assertTrue(files.any { it.extension == "local" })
        files.forEach { file ->
            val text = file.readBytes().toString(Charsets.ISO_8859_1)
            assertFalse(file.name, SENTINEL in text || PATH in text)
        }
    }

    private fun onMain(block: () -> Unit) = instrumentation.runOnMainSync(block)

    private companion object {
        const val PATH = "synthetic/pending"
        const val SENTINEL = "passmesh-pending-sentinel"
        const val NOTE = "$SENTINEL codes\n\n  code-one\nusername: not a field"
    }
}
