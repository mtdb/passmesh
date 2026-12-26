package io.github.mtdb.passmesh.ui

import androidx.test.ext.junit.runners.AndroidJUnit4
import io.github.mtdb.passmesh.core.EntryTextCheck
import io.github.mtdb.passmesh.core.ProposedChange
import io.github.mtdb.passmesh.core.Reader
import io.github.mtdb.passmesh.core.TextProblem
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class WriterSecurityTest {
    @Test
    fun readAccessDoesNotEnableWriterActions() {
        assertFalse(writerCanPropose("read"))
        assertFalse(writerCanPropose(""))
        assertTrue(writerCanPropose("write"))
    }

    @Test
    fun aProposalForgetsItsText() {
        val text = "synthetic secret\nusername: someone".toByteArray()
        val create = SecretAction.Propose(ProposedChange("create", path = "synthetic/path"), text)

        create.forget()

        assertTrue(text.all { it == 0.toByte() })
    }

    @Test
    fun entryTextIsCheckedByTheCliParser() {
        assertEquals(
            EntryTextCheck(listOf("password", "username"), null, 0),
            Reader.checkEntryText("synthetic secret\r\nusername: someone\n"),
        )
        assertEquals(
            EntryTextCheck(listOf("url", "note"), null, 0),
            Reader.checkEntryText("\nurl:\n---\nRecovery codes\nusername: not a field"),
        )
        assertEquals(
            EntryTextCheck(emptyList(), TextProblem.NOTE, 2),
            Reader.checkEntryText("synthetic secret\nnote: text"),
        )
        assertEquals(EntryTextCheck(emptyList(), TextProblem.EMPTY, 0), Reader.checkEntryText(""))
        assertEquals(
            EntryTextCheck(emptyList(), TextProblem.FORM, 3),
            Reader.checkEntryText("synthetic secret\nusername: someone\nno colon"),
        )
        assertEquals(
            EntryTextCheck(emptyList(), TextProblem.REPEATED, 2),
            Reader.checkEntryText("synthetic secret\npassword: again"),
        )
    }

    @Test
    fun aNewEntryNeedsAValidPath() {
        assertTrue(Reader.validPath("synthetic/account"))
        assertFalse(Reader.validPath("synthetic/"))
        assertFalse(Reader.validPath("synthetic/../account"))
        assertEquals("", initialCreatePath(""))
        assertEquals("synthetic/", initialCreatePath("synthetic"))
    }
}
