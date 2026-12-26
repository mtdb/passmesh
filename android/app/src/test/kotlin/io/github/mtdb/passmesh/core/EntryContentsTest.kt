package io.github.mtdb.passmesh.core

import org.junit.Assert.assertEquals
import org.junit.Test

class EntryContentsTest {
    @Test
    fun theNoteIsNotAField() {
        assertEquals(
            EntryContents(listOf("password", "url"), true),
            CatalogEntry("a", listOf("password", "note", "url")).contents,
        )
        assertEquals(EntryContents(listOf("password"), false), EntryContents(listOf("password")))
        assertEquals(EntryContents(emptyList(), true), EntryContents(listOf("note")))
    }
}
