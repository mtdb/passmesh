package io.github.mtdb.passmesh.ui

import io.github.mtdb.passmesh.autofill.LoginField
import io.github.mtdb.passmesh.core.CatalogEntry
import io.github.mtdb.passmesh.core.PendingState
import io.github.mtdb.passmesh.core.ProposedChange
import io.github.mtdb.passmesh.core.ReaderDevice
import io.github.mtdb.passmesh.core.UnlockedKey
import io.github.mtdb.passmesh.core.VerifiedField

/** An action on the open entry that needs SK. */
internal sealed interface SecretAction {
    data class Reveal(val field: String) : SecretAction

    data class Copy(val field: String) : SecretAction

    data object ShowStored : SecretAction

    /** [text] is the entry as the CLI's `edit` shows it, and empty for a delete. */
    data class Propose(val change: ProposedChange, val text: ByteArray) : SecretAction

    /** Opens the editor with [entry], which is an unapplied change when it is edited again. */
    data class LoadForEdit(val entry: CatalogEntry) : SecretAction

    /**
     * Reads the [fields] of [entry] to fill them in another app. [allowed] checks the link and the
     * app on the worker thread, before the entry is opened and again before its values are
     * released.
     */
    data class Fill(
        val entry: CatalogEntry,
        val fields: Set<LoginField>,
        val allowed: () -> Boolean,
    ) : SecretAction

    fun forget() {
        if (this is Propose) text.fill(0)
    }
}

internal sealed interface SecretActionResult {
    data class FieldValue(val field: String, val value: VerifiedField) : SecretActionResult

    data class CopyValue(val value: String, val invalidOtp: Boolean) : SecretActionResult

    data class StoredValue(val bytes: ByteArray) : SecretActionResult

    data class ProposalSent(val state: PendingState) : SecretActionResult

    /** The entry to edit and its stored text, which the receiver clears. */
    data class EditText(val entry: CatalogEntry, val bytes: ByteArray) : SecretActionResult

    /** The values to fill, or null if the entry may not be filled there any more. */
    data class FillValues(val values: Map<LoginField, String>?) : SecretActionResult
}

/** The result of an action after an unlock, with the key when the retention keeps it. */
internal class UnlockedAction(val key: UnlockedKey?, val result: SecretActionResult)

/** What a copy puts on the clipboard: the text of a value, or the current code of an otp field. */
internal fun copyValue(field: VerifiedField): SecretActionResult.CopyValue {
    val value = field.text(System.currentTimeMillis() / 1000)
    return SecretActionResult.CopyValue(value, field.isOtp && value.isEmpty())
}

/**
 * Runs [action] on the open [entry] on the worker thread, which serializes calls on the device and
 * its keys. A proposal and an edit name their own entry.
 */
internal fun performSecretAction(
    device: ReaderDevice,
    entry: CatalogEntry?,
    key: UnlockedKey,
    action: SecretAction,
    ck: ByteArray,
): SecretActionResult =
    when (action) {
        is SecretAction.Reveal ->
            SecretActionResult.FieldValue(
                action.field,
                device.field(checkNotNull(entry), action.field, key, ck),
            )
        is SecretAction.Copy -> {
            val field = device.field(checkNotNull(entry), action.field, key, ck)
            try {
                copyValue(field)
            } finally {
                field.forget()
            }
        }
        SecretAction.ShowStored ->
            SecretActionResult.StoredValue(device.storedText(checkNotNull(entry), key, ck))
        is SecretAction.Propose -> {
            try {
                SecretActionResult.ProposalSent(device.propose(action.change, action.text, key, ck))
            } finally {
                action.forget()
            }
        }
        is SecretAction.LoadForEdit ->
            SecretActionResult.EditText(action.entry, device.storedText(action.entry, key, ck))
        is SecretAction.Fill -> SecretActionResult.FillValues(fillValues(device, key, action, ck))
    }

private fun fillValues(
    device: ReaderDevice,
    key: UnlockedKey,
    action: SecretAction.Fill,
    ck: ByteArray,
): Map<LoginField, String>? {
    if (!action.allowed()) return null
    val names = action.fields.associateBy { it.entryField }
    val values = device.values(action.entry, names.keys, key, ck).mapKeys { names.getValue(it.key) }
    // Reading may have waited for the network.
    return values.takeIf { action.allowed() }
}

internal fun forgetActionResult(result: SecretActionResult) {
    when (result) {
        is SecretActionResult.FieldValue -> result.value.forget()
        is SecretActionResult.StoredValue -> result.bytes.fill(0)
        is SecretActionResult.CopyValue -> Unit
        is SecretActionResult.ProposalSent -> Unit
        is SecretActionResult.EditText -> result.bytes.fill(0)
        is SecretActionResult.FillValues -> Unit
    }
}

internal fun writerCanPropose(access: String): Boolean = access == "write"
