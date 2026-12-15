package io.github.mtdb.passmesh

import androidx.test.ext.junit.runners.AndroidJUnit4
import io.github.mtdb.passmesh.core.Core
import io.github.mtdb.passmesh.core.OneTimeCode
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith

/** The Go core runs on the device. */
@RunWith(AndroidJUnit4::class)
class CoreTest {
    @Test
    fun computesOneTimeCodes() {
        // RFC 6238, Appendix B.
        val seed = "otpauth://totp/x?digits=8&secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ".toByteArray()
        assertEquals(OneTimeCode("94287082", 1), Core.currentCode(seed, 59))
    }
}
