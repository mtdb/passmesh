package io.github.mtdb.passmesh.ui

import io.github.mtdb.passmesh.R
import io.github.mtdb.passmesh.core.CoreException
import io.github.mtdb.passmesh.core.CoreFailure
import org.junit.Assert.assertEquals
import org.junit.Test

class FailureMessageTest {
    @Test
    fun eachFailureKeepsItsOwnMessage() {
        // Startup used to report every catalog failure as offline.
        assertEquals(
            R.string.error_verification,
            failureMessage(CoreException(CoreFailure.VERIFICATION)),
        )
        assertEquals(R.string.error_offline, failureMessage(CoreException(CoreFailure.OFFLINE)))
        assertEquals(
            R.string.error_passphrase,
            failureMessage(CoreException(CoreFailure.PASSPHRASE)),
        )
    }

    @Test
    fun otherFailuresUseTheGenericMessage() {
        assertEquals(R.string.error_generic, failureMessage(CoreException(CoreFailure.NOT_JOINED)))
        assertEquals(R.string.error_generic, failureMessage(IllegalStateException("native text")))
    }

    @Test
    fun aRefusedChangeSaysWhy() {
        assertEquals(
            R.string.error_pending_change,
            failureMessage(CoreException(CoreFailure.PENDING_CHANGE)),
        )
        assertEquals(
            R.string.error_undelivered,
            failureMessage(CoreException(CoreFailure.UNDELIVERED)),
        )
        assertEquals(R.string.error_not_sent, failureMessage(CoreException(CoreFailure.NOT_SENT)))
    }
}
