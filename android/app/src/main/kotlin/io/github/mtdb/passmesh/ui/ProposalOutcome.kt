package io.github.mtdb.passmesh.ui

import io.github.mtdb.passmesh.core.PendingProposal

internal fun proposalNotApplied(proposal: PendingProposal): Boolean {
    if (proposal.status == "pending") return false
    return proposal.status != "applied"
}
