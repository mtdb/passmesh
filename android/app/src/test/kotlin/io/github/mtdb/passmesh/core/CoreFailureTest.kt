package io.github.mtdb.passmesh.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class CoreFailureTest {
    @Test
    fun nativeMessagesAreClassifiedAndDiscarded() {
        val error =
            try {
                coreCall { throw IllegalStateException("verify: synthetic sensitive detail") }
            } catch (e: CoreException) {
                e
            }
        assertEquals(CoreFailure.VERIFICATION, error.failure)
        assertNull(error.message)
        assertNull(error.cause)
        assertEquals(CoreFailure.UNKNOWN, classifyFailure("unexpected detail"))
        assertEquals(CoreFailure.PASSPHRASE, classifyFailure("passphrase: detail"))
        assertEquals(CoreFailure.REVOKED, classifyFailure("revoked: detail"))
    }
}
