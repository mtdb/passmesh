package io.github.mtdb.passmesh.core

import io.github.mtdb.passmesh.go.mobile.Change
import io.github.mtdb.passmesh.go.mobile.Device
import io.github.mtdb.passmesh.go.mobile.HostKey
import io.github.mtdb.passmesh.go.mobile.JoinCode
import io.github.mtdb.passmesh.go.mobile.Mobile
import io.github.mtdb.passmesh.go.mobile.Secret
import io.github.mtdb.passmesh.go.mobile.SecretKey

/**
 * The names of one entry and where its values come from. It never holds field values.
 *
 * Without a [localChange] it is an approved entry of a verified catalog. With one, it is this
 * phone's own version from that pending change, which nobody has approved. A read uses exactly that
 * source and never the other one.
 */
data class CatalogEntry(
    val path: String,
    val fields: List<String>,
    val id: String = "",
    val sha256: String = "",
    val localChange: String? = null,
) {
    val contents: EntryContents
        get() = EntryContents(fields)
}

/** The field that holds an entry's note, the only one whose value may have line breaks. */
const val NOTE_FIELD = "note"

/** What an entry holds, as it is shown: its note apart from its other [fields]. */
data class EntryContents(val fields: List<String>, val hasNote: Boolean) {
    constructor(names: List<String>) : this(names - NOTE_FIELD, NOTE_FIELD in names)
}

/** Why an entry's text cannot be read; see [EntryTextCheck]. */
enum class TextProblem {
    /** The text has no password and no field. */
    EMPTY,
    /** A line is not in the form `name: value`. */
    FORM,
    /** A line repeats a field name. */
    REPEATED,
    /** A line gives the note as a field, not below a line `---`. */
    NOTE,
}

/**
 * An entry's text checked as the CLI's `edit` reads it: the field names, or the [problem] and its
 * [line], counted from 1. It holds no values.
 */
data class EntryTextCheck(val fields: List<String>, val problem: TextProblem?, val line: Int)

/** The current code of an otp field and how long it stays valid. */
data class OneTimeCode(val code: String, val secondsLeft: Long)

data class DeviceStatus(
    val name: String,
    val id: String,
    val group: String,
    val joined: Boolean,
    val master: String,
    val address: String,
    val generation: Long,
    val lastSync: Long,
    val cacheBytes: Long,
)

data class Enrollment(val request: String, val code: String, val ck: ByteArray)

class ConfirmedHost
internal constructor(internal val native: HostKey, val address: String, val fingerprint: String)

class JoinCandidate
internal constructor(
    internal val native: JoinCode,
    val address: String,
    val master: String,
    val hostFingerprints: String,
)

class UnlockedKey internal constructor(internal val native: SecretKey) {
    fun serialize(): ByteArray = coreCall { native.bytes() }

    fun wipe() = native.wipe()
}

/** A field value that keeps OTP seeds inside core and only exposes generated codes. */
class VerifiedField internal constructor(private var bytes: ByteArray, val isOtp: Boolean) {
    /** When the code that this field was read for ends, in Unix seconds, or null without a code. */
    val codeEnd: Long? =
        (System.currentTimeMillis() / 1000).let { now ->
            display(now)?.let { now + it.secondsLeft }
        }

    fun storedBytes(): ByteArray = bytes.clone()

    fun display(nowSeconds: Long): OneTimeCode? =
        if (!isOtp) null
        else
            runCatching {
                coreCall {
                    Mobile.currentCode(bytes, nowSeconds).let {
                        OneTimeCode(it.code, it.secondsLeft)
                    }
                }
            }
                .getOrNull()

    fun text(nowSeconds: Long): String =
        if (isOtp) display(nowSeconds)?.code.orEmpty() else bytes.toString(Charsets.UTF_8)

    fun forget() {
        bytes.fill(0)
        bytes = ByteArray(0)
    }
}

object Reader {
    fun enroll(
        directory: String,
        name: String,
        group: String,
        access: String,
        passphrase: ByteArray,
    ): Enrollment = coreCall {
        Mobile.enrollWithAccess(directory, name, group, access, passphrase).let {
            Enrollment(it.request, it.requestCode, it.ck)
        }
    }

    fun isEnrolled(directory: String): Boolean = Mobile.isEnrolled(directory)

    fun load(directory: String): ReaderDevice = coreCall { ReaderDevice(Mobile.load(directory)) }

    fun unlock(directory: String, passphrase: ByteArray): UnlockedKey = coreCall {
        UnlockedKey(Mobile.unlockSecretKey(directory, passphrase))
    }

    fun keyFromBytes(bytes: ByteArray): UnlockedKey = coreCall {
        UnlockedKey(Mobile.secretKeyFromBytes(bytes))
    }

    /** Checks an entry's text with the CLI's parser, so the app and the CLI agree on it. */
    fun checkEntryText(text: String): EntryTextCheck {
        val bytes = text.toByteArray(Charsets.UTF_8)
        val native =
            try {
                Mobile.readEntryText(bytes)
            } finally {
                bytes.fill(0)
            }
        try {
            val count = native.fieldCount()
            require(count in 0..Int.MAX_VALUE.toLong())
            val problem =
                when (native.problem) {
                    "" -> null
                    Mobile.TextEmpty -> TextProblem.EMPTY
                    Mobile.TextRepeated -> TextProblem.REPEATED
                    Mobile.TextNote -> TextProblem.NOTE
                    else -> TextProblem.FORM
                }
            return EntryTextCheck(
                (0 until count.toInt()).map { native.fieldName(it.toLong()) },
                problem,
                native.line.toInt(),
            )
        } finally {
            native.forget()
        }
    }

    /** Whether [path], as typed, can name a new entry. */
    fun validPath(path: String): Boolean = Mobile.validPath(path)

    fun readJoinCode(text: String): JoinCandidate = coreCall {
        candidate(Mobile.readJoinCode(text))
    }

    fun probeHost(address: String): ConfirmedHost = coreCall {
        Mobile.probeHostKey(address).let { ConfirmedHost(it, address, it.fingerprint) }
    }

    fun manualJoinCode(address: String, fingerprint: String, host: ConfirmedHost): JoinCandidate =
        coreCall {
            require(address == host.address)
            candidate(Mobile.manualJoinCode(address, fingerprint, host.native))
        }

    private fun candidate(code: JoinCode) =
        JoinCandidate(code, code.url, code.master, code.hostKeyFingerprints)
}

/** Calls on a device and its keys must be serialized by the caller. */
class ReaderDevice internal constructor(private val native: Device) {
    fun access(): String = coreCall { native.access() }

    fun pending(ck: ByteArray): List<PendingChange> = coreCall {
        parsePending(native.pending(ck).toString(Charsets.UTF_8))
    }

    /**
     * Saves [change] on this phone and sends it. [text] is the entry as the CLI's `edit` shows it,
     * and empty for a delete; the caller clears it. The result is [PendingState.WAITING], or
     * [PendingState.SENDING] if the delivery is not confirmed.
     */
    fun propose(
        change: ProposedChange,
        text: ByteArray,
        key: UnlockedKey,
        ck: ByteArray,
    ): PendingState = coreCall {
        val request =
            Change().apply {
                op = change.operation
                entryID = change.entryId
                base = change.base
                path = change.path
                replaces = change.replaces
            }
        pendingState(native.propose(request, text, key.native, ck).state)
    }

    /** Sends an unconfirmed change again if it did not arrive. It needs no SK. */
    fun resend(changeId: String, ck: ByteArray) {
        coreCall { native.resend(changeId, ck) }
    }

    fun discard(changeId: String, ck: ByteArray) = coreCall { native.discard(changeId, ck) }

    fun request(): String = coreCall { native.request() }

    fun requestCode(): String = coreCall { native.requestCode() }

    fun join(code: JoinCandidate, ck: ByteArray) = coreCall { native.join(code.native, ck) }

    fun open(ck: ByteArray) = coreCall { native.open(ck) }

    fun sync(ck: ByteArray) = coreCall { native.sync(ck) }

    fun clearCache() = coreCall { native.clearCache() }

    fun status(): DeviceStatus = coreCall {
        native.status().let {
            DeviceStatus(
                it.deviceName,
                it.deviceID,
                it.group,
                it.joined,
                it.master,
                it.url,
                it.generation,
                it.lastSync,
                it.cacheBytes,
            )
        }
    }

    fun catalog(): List<CatalogEntry> = coreCall {
        val count = native.entryCount()
        require(count in 0..Int.MAX_VALUE.toLong())
        (0 until count.toInt()).map { i ->
            val entry = native.entry(i.toLong())
            val fields = entry.fieldCount()
            require(fields in 0..Int.MAX_VALUE.toLong())
            CatalogEntry(
                entry.path,
                (0 until fields.toInt()).map { entry.fieldName(it.toLong()) },
                entry.id,
                entry.hash,
            )
        }
    }

    fun isDownloaded(path: String): Boolean = coreCall { native.isDownloaded(path) }

    /** Reads one field of [entry] from exactly the source that [entry] names. */
    fun field(entry: CatalogEntry, name: String, key: UnlockedKey, ck: ByteArray): VerifiedField =
        withSecret(entry, key, ck) { secret ->
            val count = secret.fieldCount()
            require(count in 0..Int.MAX_VALUE.toLong())
            val index =
                (0 until count.toInt()).firstOrNull { secret.fieldName(it.toLong()) == name }
                    ?: throw CoreException(CoreFailure.NOT_FOUND)
            VerifiedField(secret.fieldValue(index.toLong()), name == "otp")
        }

    /** The values of the fields in [names] that [entry] has and that are not empty. */
    fun values(
        entry: CatalogEntry,
        names: Set<String>,
        key: UnlockedKey,
        ck: ByteArray,
    ): Map<String, String> =
        withSecret(entry, key, ck) { secret ->
            val count = secret.fieldCount()
            require(count in 0..Int.MAX_VALUE.toLong())
            (0 until count)
                .filter { secret.fieldName(it) in names }
                .associate { index ->
                    val bytes = secret.fieldValue(index)
                    try {
                        secret.fieldName(index) to bytes.toString(Charsets.UTF_8)
                    } finally {
                        bytes.fill(0)
                    }
                }
                .filterValues(String::isNotEmpty)
        }

    /** The text of [entry] from exactly the source that [entry] names. */
    fun storedText(entry: CatalogEntry, key: UnlockedKey, ck: ByteArray): ByteArray =
        withSecret(entry, key, ck) { secret ->
            try {
                coreCall { secret.storedText() }
            } catch (error: CoreException) {
                if (error.failure == CoreFailure.INVALID)
                    throw CoreException(CoreFailure.STORED_FORMAT)
                throw error
            }
        }

    private fun <T> withSecret(
        entry: CatalogEntry,
        key: UnlockedKey,
        ck: ByteArray,
        use: (Secret) -> T,
    ): T = coreCall {
        val change = entry.localChange
        val secret =
            if (change == null) native.openEntry(entry.path, key.native)
            else native.openLocal(change, key.native, ck)
        try {
            use(secret)
        } finally {
            secret.forget()
        }
    }
}
