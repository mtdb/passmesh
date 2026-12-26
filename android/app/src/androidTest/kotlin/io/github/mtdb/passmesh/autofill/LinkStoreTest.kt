package io.github.mtdb.passmesh.autofill

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import io.github.mtdb.passmesh.core.CatalogEntry
import java.io.File
import java.util.UUID
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Test
import org.junit.runner.RunWith

/** A31: links are exact, encrypted, and end with their entry. */
@RunWith(AndroidJUnit4::class)
class LinkStoreTest {
    private val context = InstrumentationRegistry.getInstrumentation().targetContext
    private val id = UUID.randomUUID().toString()
    private val file = File(context.noBackupFilesDir, "links-test-$id")
    private val store = LinkStore(file, "passmesh.test.links.$id")

    private val site = EntryLink(FillTarget.Site("login.example.com"), "e1", "synthetic/account")
    private val app =
        EntryLink(FillTarget.App("com.example.app", listOf("aa")), "e2", "synthetic/other")

    @After fun delete() = store.delete()

    @Test
    fun keepsBothKindsOfLinkEncrypted() {
        assertEquals(emptyList<EntryLink>(), store.load())
        store.add(site)
        store.add(app)
        assertEquals(listOf(site, app), LinkStore(file, "passmesh.test.links.$id").load())
        // Linking the same entry again does not repeat it.
        assertEquals(listOf(app, site), store.add(site))

        val stored = file.readBytes().toString(Charsets.ISO_8859_1)
        for (name in listOf("synthetic", "example")) assertFalse(name, name in stored)

        assertEquals(listOf(app), store.remove(site))
    }

    @Test
    fun aLinkEndsWhenItsEntryLeavesOrMoves() {
        store.add(site)
        store.add(app)
        val moved = CatalogEntry("synthetic/moved", listOf("password"), "e1")
        val same = CatalogEntry("synthetic/other", listOf("password"), "e2")
        assertEquals(listOf(app), store.removeStale(listOf(moved, same)))
        assertEquals(listOf(app), store.load())
        assertEquals(emptyList<EntryLink>(), store.removeStale(emptyList()))
    }

    @Test
    fun anAlteredFileIsRejected() {
        store.add(site)
        val bytes = file.readBytes()
        bytes[bytes.size - 1] = (bytes.last().toInt() xor 1).toByte()
        file.writeBytes(bytes)
        assertThrows(Exception::class.java) { store.load() }
    }
}
