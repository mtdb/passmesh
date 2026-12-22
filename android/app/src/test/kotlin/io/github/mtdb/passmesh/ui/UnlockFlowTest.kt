package io.github.mtdb.passmesh.ui

import io.github.mtdb.passmesh.core.ProposedChange
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

class UnlockFlowTest {
    private val reveal = SecretAction.Reveal("password")

    private fun beginBiometric(flow: UnlockFlow): UnlockRequest {
        flow.start(reveal, biometricEnabled = true)
        val request = checkNotNull(flow.current)
        assertEquals(UnlockStage.BIOMETRIC, request.stage)
        return checkNotNull(flow.beginBiometric(request.id))
    }

    @Test
    fun aBiometricRequestOpensOnceAndKeepsTheActionPending() {
        val flow = UnlockFlow()
        flow.start(reveal, biometricEnabled = true)
        val waiting = checkNotNull(flow.current)

        assertNull(flow.beginBiometric(waiting.id + 1))
        assertEquals(UnlockStage.BIOMETRIC, flow.current?.stage)
        val active = checkNotNull(flow.beginBiometric(waiting.id))
        assertEquals(UnlockStage.ACTIVE, active.stage)
        assertNull(flow.beginBiometric(waiting.id))
        assertEquals(active, flow.current)
    }

    @Test
    fun withoutBiometricsThePassphraseFormOpensDirectly() {
        val flow = UnlockFlow()
        flow.start(reveal, biometricEnabled = false)
        val request = checkNotNull(flow.current)

        assertEquals(UnlockStage.PASSPHRASE, request.stage)
        assertNull(flow.beginBiometric(request.id))
        assertEquals(request, flow.takePassphrase())
        assertNull(flow.current)
        assertNull(flow.takePassphrase())
    }

    @Test
    fun passphraseFallbackDoesNotReopenBiometricsUntilTheUserRetries() {
        val flow = UnlockFlow()
        val active = beginBiometric(flow)

        assertFalse(flow.retryBiometric())
        assertTrue(flow.fallBackToPassphrase(active.id))
        assertEquals(UnlockStage.PASSPHRASE, flow.current?.stage)
        assertFalse(flow.fallBackToPassphrase(active.id))
        assertTrue(flow.retryBiometric())
        assertEquals(UnlockStage.BIOMETRIC, flow.current?.stage)
        assertNull(flow.beginBiometric(active.id + 1))
        assertEquals(UnlockStage.BIOMETRIC, flow.current?.stage)
        assertEquals(UnlockStage.ACTIVE, flow.beginBiometric(active.id)?.stage)
        assertEquals(active.action, flow.current?.action)
    }

    @Test
    fun successfulAuthenticationEndsTheRequestBeforeTheActionRuns() {
        val flow = UnlockFlow()
        val active = beginBiometric(flow)

        assertEquals(active, flow.completeBiometric(active.id))
        assertNull(flow.current)
        assertNull(flow.completeBiometric(active.id))
        assertFalse(flow.fallBackToPassphrase(active.id))
    }

    @Test
    fun cancellingClearsTheRequestAndStaleCallbacksDoNothing() {
        val flow = UnlockFlow()
        val active = beginBiometric(flow)

        assertFalse(flow.cancelBiometric(active.id + 1))
        assertTrue(flow.cancelBiometric(active.id))
        assertNull(flow.current)
        assertFalse(flow.fallBackToPassphrase(active.id))
        assertFalse(flow.cancelBiometric(active.id))
        assertNull(flow.completeBiometric(active.id))

        flow.start(reveal, biometricEnabled = true)
        val next = checkNotNull(flow.current)
        assertTrue(next.id != active.id)
        assertNull(flow.beginBiometric(active.id))
        assertEquals(UnlockStage.BIOMETRIC, flow.current?.stage)
    }

    @Test
    fun anotherRequestStartsOnlyAfterTheWaitingOneEnds() {
        val flow = UnlockFlow()
        flow.start(reveal, biometricEnabled = true)
        val first = checkNotNull(flow.current)
        flow.start(SecretAction.ShowStored, biometricEnabled = true)

        assertEquals(first, flow.current)
        assertSame(first, flow.clear())
        assertNull(flow.current)
        flow.start(SecretAction.ShowStored, biometricEnabled = true)
        assertEquals(SecretAction.ShowStored, flow.current?.action)
        assertTrue(checkNotNull(flow.current).id != first.id)
    }

    @Test
    fun cancellingAProposalUnlockWipesItsTransientFields() {
        val flow = UnlockFlow()
        val fields = "secret form values".toByteArray()
        flow.start(
            SecretAction.Propose(ProposedChange("create", path = "example/site"), fields),
            biometricEnabled = true,
        )

        flow.clear()

        assertTrue(fields.all { it == 0.toByte() })
    }
}
