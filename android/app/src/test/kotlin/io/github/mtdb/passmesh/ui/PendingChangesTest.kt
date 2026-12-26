package io.github.mtdb.passmesh.ui

import io.github.mtdb.passmesh.R
import io.github.mtdb.passmesh.core.CatalogEntry
import io.github.mtdb.passmesh.core.PendingChange
import io.github.mtdb.passmesh.core.PendingNote
import io.github.mtdb.passmesh.core.PendingState
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class PendingChangesTest {
    private val approved = CatalogEntry("site/account", listOf("password"), "e1", "hash")
    private val other = CatalogEntry("site/other", listOf("password"), "e2", "other hash")
    private val update =
        PendingChange(
            "p1",
            "update",
            "e1",
            "site/account",
            PendingState.WAITING,
            listOf("password", "note"),
            hasLocal = true,
        )
    private val create = update.copy(id = "p2", operation = "create", entryId = "e3", path = "new")

    private fun index(vararg pending: PendingChange) =
        CatalogIndex(listOf(approved, other), pending.toList())

    @Test
    fun aWaitingUpdateReplacesItsRowAndNamesItsSource() {
        val index = index(update)

        val shown = checkNotNull(index.defaultEntry("e1"))
        assertEquals("p1", shown.localChange)
        assertEquals(listOf("password", "note"), shown.fields)
        assertEquals(2, index.allEntries.size)
        assertEquals(approved, index.approvedEntry("e1"))
        assertNull(index.defaultEntry("e2")?.localChange)
        assertEquals(listOf("site/account"), index.search("note").map { it.path })
    }

    @Test
    fun switchingOffersTheOtherVersionOfAnUpdateOnly() {
        val pending = listOf(update, create)
        val index = index(update, create)
        val local = checkNotNull(index.defaultEntry("e1"))

        assertEquals(approved, otherVersion(local, index, pending))
        assertEquals(local, otherVersion(approved, index, pending))
        assertNull(otherVersion(localEntry(create), index, pending))
        assertNull(otherVersion(other, index, pending))
        assertNull(otherVersion(approved, index, listOf(update.copy(hasLocal = false))))
        assertNull(otherVersion(approved, index, listOf(update.copy(operation = "delete"))))
    }

    @Test
    fun onlyChangesThatFitTheCatalogReplaceAnApprovedEntry() {
        val kept =
            listOf(
                update.copy(note = PendingNote.BASE_CHANGED),
                update.copy(hasLocal = false),
                update.copy(operation = "delete"),
                update.copy(state = PendingState.CONFLICT),
                update.copy(state = PendingState.REJECTED),
                update.copy(state = PendingState.UNKNOWN),
            )
        kept.forEach { assertEquals(approved, index(it).defaultEntry("e1")) }

        val missing = update.copy(entryId = "gone", note = PendingNote.MISSING)
        assertEquals(listOf(approved, other), index(missing).allEntries)
    }

    @Test
    fun aFillOffersOnlyVersionsThatCanStillBeApplied() {
        fun fillable(vararg pending: PendingChange) =
            fillableEntries(index(*pending), pending.toList())

        assertEquals(listOf(approved, other), fillable())
        assertEquals(listOf(localEntry(update), other), fillable(update))
        assertEquals(listOf(approved, other, localEntry(create)), fillable(create))
        val unusable =
            listOf(
                update.copy(note = PendingNote.BASE_CHANGED),
                update.copy(state = PendingState.REJECTED),
                update.copy(operation = "delete"),
                create.copy(note = PendingNote.COLLISION),
                create.copy(hasLocal = false),
                create.copy(state = PendingState.CONFLICT),
            )
        unusable.forEach { assertEquals(listOf(approved, other), fillable(it)) }
    }

    @Test
    fun anUnresolvedChangeBlocksEditingItsEntry() {
        assertEquals(update, unresolvedChange(approved, listOf(update)))
        val sending = update.copy(state = PendingState.SENDING)
        assertEquals(sending, unresolvedChange(approved, listOf(sending)))
        assertNull(unresolvedChange(other, listOf(update)))
        assertNull(unresolvedChange(approved, listOf(update.copy(state = PendingState.CONFLICT))))
    }

    @Test
    fun anOpenLocalVersionKeepsItsOwnChange() {
        val conflict = update.copy(id = "p0", state = PendingState.CONFLICT)
        val pending = listOf(conflict, update)

        assertEquals(conflict, changeOf(localEntry(conflict), pending))
        assertEquals(update, changeOf(approved, pending))
        assertNull(changeOf(localEntry(conflict), listOf(update)))
    }

    @Test
    fun unappliedChangesAreThoseTheUserHasToLookAt() {
        val missing = update.copy(id = "p3", note = PendingNote.MISSING)
        val attention =
            listOf(
                    PendingState.SENDING,
                    PendingState.CONFLICT,
                    PendingState.REJECTED,
                    PendingState.UNKNOWN,
                )
                .map { update.copy(id = "$it", state = it) } + missing

        assertEquals(attention, unappliedChanges(listOf(update, create) + attention))
    }

    @Test
    fun actionsFollowTheState() {
        val again = setOf(UnappliedAction.VIEW, UnappliedAction.EDIT_AGAIN, UnappliedAction.DISCARD)
        listOf(PendingState.CONFLICT, PendingState.REJECTED, PendingState.UNKNOWN).forEach {
            assertEquals(again, unappliedActions(update.copy(state = it), writer = true))
        }
        val conflict = update.copy(state = PendingState.CONFLICT)
        assertEquals(again - UnappliedAction.EDIT_AGAIN, unappliedActions(conflict, writer = false))
        assertEquals(
            setOf(UnappliedAction.DISCARD),
            unappliedActions(conflict.copy(hasLocal = false), writer = true),
        )
        assertEquals(
            setOf(UnappliedAction.VIEW, UnappliedAction.TRY_AGAIN, UnappliedAction.DISCARD),
            unappliedActions(update.copy(state = PendingState.SENDING), writer = true),
        )
        // Nothing is known about a damaged record, so it can only be discarded.
        val damaged = PendingChange("p5", "", "", "", PendingState.DAMAGED)
        assertEquals(setOf(UnappliedAction.DISCARD), unappliedActions(damaged, writer = true))
        assertEquals(listOf(damaged), unappliedChanges(listOf(damaged)))
        assertEquals(listOf(approved, other), index(damaged).allEntries)
        // A delivered change cannot be taken back.
        assertEquals(setOf(UnappliedAction.VIEW), unappliedActions(update, writer = true))
    }

    @Test
    fun rowsSayTheStateInWords() {
        val delete = update.copy(id = "p4", operation = "delete", entryId = "e2", hasLocal = false)
        val pending = listOf(update, delete, create.copy(state = PendingState.SENDING))
        val labels = rowLabels(CatalogIndex(listOf(approved, other), pending), pending)

        assertEquals(
            mapOf(
                "site/account" to R.string.waiting_for_master,
                "site/other" to R.string.deletion_pending,
                "new" to R.string.delivery_not_confirmed,
            ),
            labels.mapKeys { it.key.path },
        )
        assertEquals(emptyMap<CatalogEntry, Int>(), rowLabels(index(), emptyList()))
    }

    @Test
    fun warningsApplyOnlyWhileTheMasterCanStillDecide() {
        val changed = update.copy(note = PendingNote.BASE_CHANGED)
        assertEquals(R.string.change_will_conflict, changeWarning(changed))
        assertEquals(
            R.string.change_will_be_rejected,
            changeWarning(create.copy(note = PendingNote.COLLISION)),
        )
        assertNull(changeWarning(changed.copy(state = PendingState.CONFLICT)))
        assertNull(changeWarning(update))
    }

    @Test
    fun editingAgainReplacesTheApprovedVersionThatIsShownNow() {
        val local = localEntry(update.copy(state = PendingState.CONFLICT))

        assertEquals(
            EntryDraft(approved, "site/account", "text", "p1"),
            draftAgain(local, approved, "text"),
        )
        // The entry has left the catalog, so its text becomes a new entry.
        assertEquals(
            EntryDraft(null, "site/account", "text", "p1"),
            draftAgain(local, null, "text"),
        )
    }
}
