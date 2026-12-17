package io.github.mtdb.passmesh.keys

import org.junit.Assert.assertEquals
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
    fun remainingTimeCountsDownToTheDeadlineAndFollowsTightening() {
        var now = 1_000L
        val session = SessionDeadline { now }
        assertEquals(0, session.remainingMillis())
        session.unlock(60_000)
        now += 15_000
        assertEquals(45_000, session.remainingMillis())
        session.tighten(20_000)
        assertEquals(5_000, session.remainingMillis())
        now += 5_000
        assertEquals(0, session.remainingMillis())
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
