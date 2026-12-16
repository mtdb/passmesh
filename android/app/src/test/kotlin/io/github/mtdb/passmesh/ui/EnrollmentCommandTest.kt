package io.github.mtdb.passmesh.ui

import org.junit.Assert.assertEquals
import org.junit.Test

class EnrollmentCommandTest {
    @Test
    fun commandUsesTheRequestPrefixOnlyOnce() {
        assertEquals(
            "passmesh device add passmesh-request:synthetic",
            enrollmentCommand("passmesh-request:synthetic"),
        )
    }
}
