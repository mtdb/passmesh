package io.github.mtdb.passmesh.ui

import org.junit.Assert.assertEquals
import org.junit.Test

class EditorDeadlineTest {
    @Test
    fun expiresThirtySecondsAfterBackgrounding() {
        var now = 100L
        val deadline = EditorDeadline { now }
        deadline.start()
        now += 29_999L
        assertEquals(1L, deadline.remainingMillis())
        now++
        assertEquals(0L, deadline.remainingMillis())
        now += 5_000L
        assertEquals(0L, deadline.remainingMillis())
    }

    @Test
    fun clearingAndStartingAgainUsesANewDeadline() {
        var now = 100L
        val deadline = EditorDeadline { now }
        deadline.start()
        now += 10_000L
        deadline.clear()
        assertEquals(0L, deadline.remainingMillis())
        deadline.start()
        assertEquals(30_000L, deadline.remainingMillis())
    }
}
