package io.github.mtdb.passmesh.ui

import io.github.mtdb.passmesh.R
import org.junit.Assert.assertEquals
import org.junit.Test

class LockIconTest {
    @Test
    fun iconAndLabelFollowKeyState() {
        assertEquals(R.drawable.ic_lock, lockIcon(false))
        assertEquals(R.string.status_locked, lockLabel(false))
        assertEquals(R.drawable.ic_lock_open, lockIcon(true))
        assertEquals(R.string.lock_unlocked_action, lockLabel(true))
    }
}
