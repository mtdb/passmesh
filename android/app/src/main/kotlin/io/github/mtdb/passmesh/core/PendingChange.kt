package io.github.mtdb.passmesh.core

import org.json.JSONArray
import org.json.JSONObject

/** The state of a pending change; see "Pending changes" in docs/core.md. */
enum class PendingState {
    /** Saved on this phone, but its delivery is not confirmed. */
    SENDING,
    /** Delivered, and the master has not decided yet. */
    WAITING,
    CONFLICT,
    REJECTED,
    /** The result cannot be known. */
    UNKNOWN,
    /** Its record cannot be read, so only its [PendingChange.id] is known. */
    DAMAGED,
}

/** What the accepted catalog says about a pending change. */
enum class PendingNote {
    /** A new entry whose path belongs to an approved entry: it will be rejected. */
    COLLISION,
    /** The approved entry has another file since: the change conflicts if its content differs. */
    BASE_CHANGED,
    /** The approved entry has left the catalog. */
    MISSING,
}

/** One of this phone's own changes that is not applied. It holds names, never values. */
data class PendingChange(
    val id: String,
    val operation: String,
    val entryId: String,
    val path: String,
    val state: PendingState,
    val fields: List<String> = emptyList(),
    val hasLocal: Boolean = false,
    val note: PendingNote? = null,
) {
    /** The master may still apply it. */
    val unresolved: Boolean
        get() = state == PendingState.SENDING || state == PendingState.WAITING
}

/** What the user asks the master to do; see `Change` in the Go core. */
data class ProposedChange(
    val operation: String,
    val entryId: String = "",
    val base: String = "",
    val path: String = "",
    val replaces: String = "",
)

internal fun parsePending(json: String): List<PendingChange> {
    val array = JSONArray(json)
    return (0 until array.length()).map { pendingChange(array.getJSONObject(it)) }
}

private fun pendingChange(item: JSONObject): PendingChange {
    val fields = item.getJSONArray("fields")
    return PendingChange(
        id = item.getString("id"),
        operation = item.getString("op"),
        entryId = item.getString("entry_id"),
        path = item.getString("path"),
        state = pendingState(item.getString("state")),
        fields = (0 until fields.length()).map(fields::getString),
        hasLocal = item.getBoolean("has_local"),
        note = pendingNote(item.optString("note")),
    )
}

internal fun pendingState(state: String): PendingState =
    when (state) {
        "sending" -> PendingState.SENDING
        "waiting" -> PendingState.WAITING
        "conflict" -> PendingState.CONFLICT
        "rejected" -> PendingState.REJECTED
        "damaged" -> PendingState.DAMAGED
        else -> PendingState.UNKNOWN
    }

internal fun pendingNote(note: String): PendingNote? =
    when (note) {
        "collision" -> PendingNote.COLLISION
        "base-changed" -> PendingNote.BASE_CHANGED
        "missing" -> PendingNote.MISSING
        else -> null
    }
