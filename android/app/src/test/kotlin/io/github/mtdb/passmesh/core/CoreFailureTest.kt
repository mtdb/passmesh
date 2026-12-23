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

    @Test
    fun writerFailuresHaveTheirOwnCategories() {
        assertEquals(CoreFailure.PENDING_CHANGE, classifyFailure("pending: detail"))
        assertEquals(CoreFailure.UNDELIVERED, classifyFailure("undelivered: detail"))
        assertEquals(CoreFailure.NOT_SENT, classifyFailure("not-sent: detail"))
    }

    @Test
    fun anUnfamiliarStateIsUnknownAndNeverWaiting() {
        assertEquals(PendingState.WAITING, pendingState("waiting"))
        assertEquals(PendingState.SENDING, pendingState("sending"))
        assertEquals(PendingState.DAMAGED, pendingState("damaged"))
        assertEquals(PendingState.UNKNOWN, pendingState("something new"))
        assertEquals(PendingNote.MISSING, pendingNote("missing"))
        assertNull(pendingNote(""))
    }
}
