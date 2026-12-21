package io.github.mtdb.passmesh.ui

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

class EditorStateTest {
    @Test
    fun changeTrackerIgnoresTheValueItStartedWith() {
        // The editor dialogs clear themselves when the lock epoch changes; opening one must not.
        val tracker = ChangeTracker(3L)
        assertFalse(tracker.changed(3L))
        assertTrue(tracker.changed(4L))
        assertFalse(tracker.changed(4L))
        assertTrue(tracker.changed(3L))
    }

    @Test
    fun changeTrackerReportsEveryChangeOfAFlag() {
        val tracker = ChangeTracker(true)
        assertFalse(tracker.changed(true))
        assertTrue(tracker.changed(false))
        assertTrue(tracker.changed(true))
    }

    @Test
    fun loadedEditValuesAreHandedOverIntact() {
        val values = mapOf("password" to "synthetic", "username" to "someone")
        val loaded =
            loadEditFields(listOf("password", "username")) { values.getValue(it).toByteArray() }
        assertEquals(listOf("password", "username"), loaded.map { it.first })
        assertArrayEquals("synthetic".toByteArray(), loaded[0].second)
        assertArrayEquals("someone".toByteArray(), loaded[1].second)
    }

    @Test
    fun aFailedLoadClearsTheValuesReadSoFar() {
        val first = "synthetic".toByteArray()
        try {
            loadEditFields(listOf("password", "broken")) {
                if (it == "password") first else error("unreadable")
            }
            fail("the failed read was not reported")
        } catch (expected: IllegalStateException) {
            assertTrue(first.all { it == 0.toByte() })
        }
    }
}
