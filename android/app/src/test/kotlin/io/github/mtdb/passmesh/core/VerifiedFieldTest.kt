package io.github.mtdb.passmesh.core

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertNotEquals
import org.junit.Test

class VerifiedFieldTest {
    @Test
    fun storedBytesPreserveOtpSeedForEditing() {
        val seed = "JBSWY3DPEHPK3PXP".toByteArray()
        val field = VerifiedField(seed.clone(), isOtp = true)
        val stored = field.storedBytes()

        assertArrayEquals(seed, stored)
        assertNotEquals(seed.decodeToString(), field.text(1_700_000_000))

        stored.fill(0)
        field.forget()
        seed.fill(0)
    }
}
