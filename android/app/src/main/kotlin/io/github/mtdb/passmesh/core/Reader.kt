package io.github.mtdb.passmesh.core

import io.github.mtdb.passmesh.go.mobile.Device
import io.github.mtdb.passmesh.go.mobile.HostKey
import io.github.mtdb.passmesh.go.mobile.JoinCode
import io.github.mtdb.passmesh.go.mobile.Mobile
import io.github.mtdb.passmesh.go.mobile.SecretKey
import org.json.JSONArray
import org.json.JSONObject

/** The names of one entry, copied from a verified catalog. It never holds field values. */
data class CatalogEntry(
    val path: String,
    val fields: List<String>,
    val id: String = "",
    val sha256: String = "",
)

data class PendingProposal(
    val id: String,
    val operation: String,
    val entryId: String,
    val path: String,
    val seq: Long,
    val status: String = "pending",
)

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

    fun pending(ck: ByteArray): List<PendingProposal> = coreCall {
        val bytes = native.pending(ck)
        try {
            val array = JSONArray(bytes.toString(Charsets.UTF_8))
            (0 until array.length()).map { i ->
                val item = array.getJSONObject(i)
                PendingProposal(
                    item.getString("id"),
                    item.getString("op"),
                    item.getString("entry_id"),
                    item.getString("path"),
                    item.getLong("seq"),
                    item.optString("status", "pending"),
                )
            }
        } finally {
            bytes.fill(0)
        }
    }

    fun resolvePending(ids: List<String>) = coreCall {
        native.resolvePending(JSONArray(ids).toString().toByteArray(Charsets.UTF_8))
    }

    fun proposeCreate(
        path: String,
        names: List<String>,
        values: List<String>,
        key: UnlockedKey,
        ck: ByteArray,
    ): String = coreCall {
        native.propose("create", "", path, fieldsJson(names, values), key.native, ck)
    }

    fun proposeUpdate(
        entryId: String,
        names: List<String>,
        values: List<String>,
        key: UnlockedKey,
        ck: ByteArray,
    ): String = coreCall {
        native.propose("update", entryId, "", fieldsJson(names, values), key.native, ck)
    }

    fun proposeDelete(entryId: String, key: UnlockedKey, ck: ByteArray): String = coreCall {
        native.propose("delete", entryId, "", ByteArray(0), key.native, ck)
    }

    private fun fieldsJson(names: List<String>, values: List<String>): ByteArray {
        require(names.size == values.size)
        return JSONArray()
            .apply {
                names.indices.forEach { index ->
                    put(JSONObject().put("name", names[index]).put("value", values[index]))
                }
            }
            .toString()
            .toByteArray(Charsets.UTF_8)
    }

    fun request(): String = coreCall { native.request() }

    fun requestCode(): String = coreCall { native.requestCode() }

    fun join(code: JoinCandidate, ck: ByteArray) = coreCall { native.join(code.native, ck) }

    fun setAddress(address: String, host: ConfirmedHost) = coreCall {
        require(address == host.address)
        native.setAddress(address, host.native)
    }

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
                entry.hash(),
            )
        }
    }

    fun isDownloaded(path: String): Boolean = coreCall { native.isDownloaded(path) }

    fun field(path: String, name: String, key: UnlockedKey): VerifiedField = coreCall {
        val secret = native.openEntry(path, key.native)
        try {
            val count = secret.fieldCount()
            require(count in 0..Int.MAX_VALUE.toLong())
            val index =
                (0 until count.toInt()).firstOrNull { secret.fieldName(it.toLong()) == name }
                    ?: throw CoreException(CoreFailure.NOT_FOUND)
            VerifiedField(secret.fieldValue(index.toLong()), name == "otp")
        } finally {
            secret.forget()
        }
    }

    fun storedText(path: String, key: UnlockedKey): ByteArray = coreCall {
        val secret = native.openEntry(path, key.native)
        try {
            try {
                secret.storedText()
            } catch (error: CoreException) {
                if (error.failure == CoreFailure.INVALID)
                    throw CoreException(CoreFailure.STORED_FORMAT)
                throw error
            }
        } finally {
            secret.forget()
        }
    }
}
