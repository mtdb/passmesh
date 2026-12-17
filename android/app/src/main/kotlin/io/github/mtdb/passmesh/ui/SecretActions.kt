package io.github.mtdb.passmesh.ui

import io.github.mtdb.passmesh.core.ReaderDevice
import io.github.mtdb.passmesh.core.UnlockedKey
import io.github.mtdb.passmesh.core.VerifiedField

/** An action on the open entry that needs SK. */
internal sealed interface SecretAction {
    data class Reveal(val field: String) : SecretAction

    data class Copy(val field: String) : SecretAction

    data object ShowStored : SecretAction
}

internal sealed interface SecretActionResult {
    data class FieldValue(val field: String, val value: VerifiedField) : SecretActionResult

    data class CopyValue(val value: String, val invalidOtp: Boolean) : SecretActionResult

    data class StoredValue(val bytes: ByteArray) : SecretActionResult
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
    }

internal fun forgetActionResult(result: SecretActionResult) {
    when (result) {
        is SecretActionResult.FieldValue -> result.value.forget()
        is SecretActionResult.StoredValue -> result.bytes.fill(0)
        is SecretActionResult.CopyValue -> Unit
    }
}
