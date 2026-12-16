package io.github.mtdb.passmesh.keys

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SessionDeadlineTest {
    @Test
    fun expiryUsesOriginalUnlockAndDoesNotExtendOnUse() {
        var now = 100L
        val session = SessionDeadline { now }
        session.unlock(300_000)
        now += 299_999
        assertTrue(session.isValid())
        now++
        assertFalse(session.isValid())
    }

    @Test
    fun tighteningAndManualLockInvalidateTheSession() {
        var now = 0L
        val session = SessionDeadline { now }
        session.unlock(300_000)
        now = 20_000
        session.tighten(30_000)
        session.tighten(600_000)
        assertTrue(session.isValid())
        now = 30_000
        assertFalse(session.isValid())
        session.unlock(1)
        session.lock()
        assertFalse(session.isValid())
        session.unlock(0)
        assertFalse(session.isValid())
    }
}
