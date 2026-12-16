package io.github.mtdb.passmesh.ui

import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class OperationEpochTest {
    @Test
    fun resultFromBlockedNativeReadIsDiscardedAfterLock() {
        val epoch = OperationEpoch()
        val token = epoch.capture()
        val worker = Executors.newSingleThreadExecutor()
        val enteredRead = CountDownLatch(1)
        val resumeRead = CountDownLatch(1)
        val resultHandled = CountDownLatch(1)
        val published = AtomicBoolean(false)
        val discarded = AtomicBoolean(false)
        val secret = ByteArray(32) { (it + 1).toByte() }

        try {
            worker.execute {
                try {
                    enteredRead.countDown()
                    check(resumeRead.await(5, TimeUnit.SECONDS))
                    deliverIfCurrent(
                        epoch,
                        token,
                        additionalCheck = { true },
                        value = secret,
                        deliver = { published.set(true) },
                        discard = {
                            discarded.set(true)
                            it.fill(0)
                        },
                    )
                } finally {
                    resultHandled.countDown()
                }
            }

            assertTrue(enteredRead.await(5, TimeUnit.SECONDS))
            epoch.invalidate()
            resumeRead.countDown()
            assertTrue(resultHandled.await(5, TimeUnit.SECONDS))
            assertFalse(published.get())
            assertTrue(discarded.get())
            assertArrayEquals(ByteArray(secret.size), secret)
        } finally {
            resumeRead.countDown()
            worker.shutdownNow()
        }
    }
}
