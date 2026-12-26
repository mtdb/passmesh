package io.github.mtdb.passmesh.ui

import io.github.mtdb.passmesh.R
import io.github.mtdb.passmesh.core.CatalogEntry
import io.github.mtdb.passmesh.core.PendingChange
import io.github.mtdb.passmesh.core.PendingNote
import io.github.mtdb.passmesh.core.PendingState

/**
 * What the catalog shows: every approved entry, as its local version while an update waits, and
 * then the pending new entries. An update that will conflict leaves the approved version, and one
 * whose entry has left the catalog appears only among the unapplied changes.
 */
internal fun browsableEntries(
    approved: List<CatalogEntry>,
    pending: List<PendingChange>,
): List<CatalogEntry> {
    val waiting = pending.filter { it.unresolved }
    val updates = waiting.filter { it.operation == "update" && it.hasLocal && it.note == null }
    val updateByEntry = updates.associateBy { it.entryId }
    val creates = waiting.filter { it.operation == "create" }.map(::localEntry)
    return approved.map { entry -> updateByEntry[entry.id]?.let(::localEntry) ?: entry } + creates
}

/** This phone's own version of the entry that [change] creates or updates. */
internal fun localEntry(change: PendingChange) =
    CatalogEntry(change.path, change.fields, change.entryId, localChange = change.id)

/** The change that blocks editing [entry], if the master may still apply one. */
internal fun unresolvedChange(entry: CatalogEntry, pending: List<PendingChange>): PendingChange? =
    pending.lastOrNull {
        it.unresolved && it.entryId == entry.id
    }

/** The change that [entry] is the local version of, or else the one that is waiting for it. */
internal fun changeOf(entry: CatalogEntry, pending: List<PendingChange>): PendingChange? =
    if (entry.localChange == null) unresolvedChange(entry, pending)
    else pending.firstOrNull { it.id == entry.localChange }

/** False only for a local version whose text this phone does not have. */
internal fun hasText(entry: CatalogEntry?, change: PendingChange?): Boolean =
    entry?.localChange == null || change?.hasLocal == true

/**
 * The entries to offer for a fill: the versions that the catalog shows, except a new entry that
 * will be rejected and a version without its text.
 */
internal fun fillableEntries(
    index: CatalogIndex,
    pending: List<PendingChange>,
): List<CatalogEntry> =
    index.allEntries.filter { entry ->
        val change = changeOf(entry, pending)
        hasText(entry, change) && (entry.localChange == null || change?.note == null)
    }

/** The changes to look at: not applied, not confirmed, unreadable, or without an entry. */
internal fun unappliedChanges(pending: List<PendingChange>): List<PendingChange> = pending.filter {
    it.state != PendingState.WAITING || it.note == PendingNote.MISSING
}

internal enum class UnappliedAction {
    VIEW,
    EDIT_AGAIN,
    TRY_AGAIN,
    DISCARD,
}

/** What the user can do about an unapplied [change]. A delivered one waits for the master. */
internal fun unappliedActions(change: PendingChange, writer: Boolean): Set<UnappliedAction> =
    buildSet {
        if (change.hasLocal) add(UnappliedAction.VIEW)
        if (change.hasLocal && !change.unresolved && writer) add(UnappliedAction.EDIT_AGAIN)
        if (change.state == PendingState.SENDING) add(UnappliedAction.TRY_AGAIN)
        if (change.state != PendingState.WAITING) add(UnappliedAction.DISCARD)
    }

/** The other version of [entry] to switch to while an update of it waits. */
internal fun otherVersion(
    entry: CatalogEntry,
    index: CatalogIndex,
    pending: List<PendingChange>,
): CatalogEntry? {
    val change = unresolvedChange(entry, pending) ?: return null
    if (change.operation != "update") return null
    return if (entry.localChange != null) index.approvedEntry(entry.id)
    else change.takeIf { it.hasLocal }?.let(::localEntry)
}

/** The state of [change] in words. */
internal fun changeLabel(change: PendingChange): Int =
    when (change.state) {
        PendingState.SENDING -> R.string.delivery_not_confirmed
        PendingState.WAITING ->
            if (change.operation == "delete") R.string.deletion_pending
            else R.string.waiting_for_master
        PendingState.CONFLICT -> R.string.change_conflict
        PendingState.REJECTED -> R.string.change_rejected
        PendingState.UNKNOWN -> R.string.change_unknown
        PendingState.DAMAGED -> R.string.change_damaged
    }

/** What will happen to a [change] that the catalog no longer fits, or null. */
internal fun changeWarning(change: PendingChange): Int? =
    when (change.note.takeIf { change.unresolved }) {
        PendingNote.COLLISION -> R.string.change_will_be_rejected
        PendingNote.BASE_CHANGED -> R.string.change_will_conflict
        PendingNote.MISSING -> R.string.change_entry_missing
        null -> null
    }

/** The state each entry's row shows, for the entries that have a change on its way. */
internal fun rowLabels(index: CatalogIndex, pending: List<PendingChange>): Map<CatalogEntry, Int> =
    buildMap {
        for (entry in index.allEntries) {
            changeOf(entry, pending)?.let { put(entry, changeLabel(it)) }
        }
    }

internal fun operationLabel(change: PendingChange): Int =
    when (change.operation) {
        "create" -> R.string.change_create
        "update" -> R.string.change_update
        else -> R.string.change_delete
    }

/**
 * The editor for changing the unapplied [local] version again. If the catalog still has the entry,
 * it replaces the [approved] version that the user can see now; otherwise it is a new entry.
 */
internal fun draftAgain(local: CatalogEntry, approved: CatalogEntry?, text: String) =
    EntryDraft(approved, approved?.path ?: local.path, text, local.localChange.orEmpty())
