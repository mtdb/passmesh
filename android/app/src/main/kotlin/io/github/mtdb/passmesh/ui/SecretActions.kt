package io.github.mtdb.passmesh.ui

import io.github.mtdb.passmesh.core.ReaderDevice
import io.github.mtdb.passmesh.core.UnlockedKey
import io.github.mtdb.passmesh.core.VerifiedField

/** An action on the open entry that needs SK. */
internal sealed interface SecretAction {
    data class Reveal(val field: String) : SecretAction

    data class Copy(val field: String) : SecretAction

    data object ShowStored : SecretAction

    data class Propose(
        val operation: String,
        val entryId: String,
        val path: String,
        val fieldsJson: ByteArray,
    ) : SecretAction

    data class LoadForEdit(val entry: io.github.mtdb.passmesh.core.CatalogEntry) : SecretAction

    fun forget() {
        if (this is Propose) fieldsJson.fill(0)
    }
}

internal sealed interface SecretActionResult {
    data class FieldValue(val field: String, val value: VerifiedField) : SecretActionResult

    data class CopyValue(val value: String, val invalidOtp: Boolean) : SecretActionResult

    data class StoredValue(val bytes: ByteArray) : SecretActionResult

    data object ProposalSent : SecretActionResult

    data class EditFields(val fields: List<Pair<String, ByteArray>>) : SecretActionResult
}

/** The result of an action after an unlock, with the key when the retention keeps it. */
internal class UnlockedAction(val key: UnlockedKey?, val result: SecretActionResult)

/** What a copy puts on the clipboard: the text of a value, or the current code of an otp field. */
internal fun copyValue(field: VerifiedField): SecretActionResult.CopyValue {
    val value = field.text(System.currentTimeMillis() / 1000)
    return SecretActionResult.CopyValue(value, field.isOtp && value.isEmpty())
}

/** Runs on the worker thread, which serializes calls on the device and its keys. */
internal fun performSecretAction(
    device: ReaderDevice,
    entryPath: String,
    key: UnlockedKey,
    action: SecretAction,
    ck: ByteArray? = null,
): SecretActionResult =
    when (action) {
        is SecretAction.Reveal ->
            SecretActionResult.FieldValue(action.field, device.field(entryPath, action.field, key))
        is SecretAction.Copy -> {
            val field = device.field(entryPath, action.field, key)
            try {
                copyValue(field)
            } finally {
                field.forget()
            }
        }
        SecretAction.ShowStored -> SecretActionResult.StoredValue(device.storedText(entryPath, key))
        is SecretAction.Propose -> {
            try {
                val fields = proposalFields(action)
                val names = fields.map { it.first }
                val values = fields.map { it.second }
                val catalogKey = checkNotNull(ck)
                when (action.operation) {
                    "create" -> device.proposeCreate(action.path, names, values, key, catalogKey)
                    "update" -> device.proposeUpdate(action.entryId, names, values, key, catalogKey)
                    "delete" -> device.proposeDelete(action.entryId, key, catalogKey)
                    else -> error("unsupported proposal operation")
                }
                SecretActionResult.ProposalSent
            } finally {
                action.forget()
            }
        }
        is SecretAction.LoadForEdit ->
            SecretActionResult.EditFields(
                loadEditFields(action.entry.fields) { name ->
                    val field = device.field(action.entry.path, name, key)
                    try {
                        field.storedBytes()
                    } finally {
                        field.forget()
                    }
                }
            )
    }

/** The field names and values of a proposal. A delete carries no fields, so it parses none. */
internal fun proposalFields(action: SecretAction.Propose): List<Pair<String, String>> {
    if (action.operation == "delete") return emptyList()
    val fields = org.json.JSONArray(action.fieldsJson.toString(Charsets.UTF_8))
    return (0 until fields.length()).map {
        val field = fields.getJSONObject(it)
        field.getString("name") to field.getString("value")
    }
}

/**
 * Reads each field's stored value for the editor. The returned arrays belong to the caller, which
 * clears them; if a read fails, the values read so far are cleared here.
 */
internal fun loadEditFields(
    names: List<String>,
    read: (String) -> ByteArray,
): List<Pair<String, ByteArray>> {
    val values = mutableListOf<Pair<String, ByteArray>>()
    try {
        names.forEach { name -> values += name to read(name) }
    } catch (failure: Throwable) {
        values.forEach { it.second.fill(0) }
        throw failure
    }
    return values
}

internal fun forgetActionResult(result: SecretActionResult) {
    when (result) {
        is SecretActionResult.FieldValue -> result.value.forget()
        is SecretActionResult.StoredValue -> result.bytes.fill(0)
        is SecretActionResult.CopyValue -> Unit
        SecretActionResult.ProposalSent -> Unit
        is SecretActionResult.EditFields -> result.fields.forEach { it.second.fill(0) }
    }
}
