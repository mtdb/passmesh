package io.github.mtdb.passmesh.ui

import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertArrayEquals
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
    fun editorSecretBufferCanBeClearedAtLifecycleBoundaries() {
        val secret = SecretChars("synthetic secret".toCharArray())
        assertArrayEquals("synthetic secret".toCharArray(), secret.copy())

        secret.clear()

        assertTrue(secret.copy().isEmpty())
        assertTrue(secret.display().isEmpty())
    }

    @Test
    fun deleteProposalNeedsNoFields() {
        val delete = SecretAction.Propose("delete", "entry", "synthetic/path", ByteArray(0))
        assertTrue(proposalFields(delete).isEmpty())
    }

    @Test
    fun createProposalFieldsAreParsed() {
        val json = """[{"name":"password","value":"synthetic"}]""".toByteArray()
        val create = SecretAction.Propose("create", "", "synthetic/path", json)
        assertEquals(listOf("password" to "synthetic"), proposalFields(create))
    }
}
