package io.github.mtdb.passmesh.ui

import io.github.mtdb.passmesh.core.PendingProposal
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ProposalOutcomeTest {
    @Test
    fun onlyExplicitNonAppliedOutcomesAreReported() {
        assertFalse(proposalNotApplied(pending("pending")))
        assertFalse(proposalNotApplied(pending("applied")))
        assertTrue(proposalNotApplied(pending("conflict")))
        assertTrue(proposalNotApplied(pending("rejected")))
        assertTrue(proposalNotApplied(pending("unknown")))
    }

    private fun pending(status: String) =
        PendingProposal("p1", "update", "entry", "site/account", 1, status)
}
