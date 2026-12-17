package io.github.mtdb.passmesh.ui

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.widget.Toast
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.core.content.edit
import io.github.mtdb.passmesh.R
import io.github.mtdb.passmesh.core.ConfirmedHost
import io.github.mtdb.passmesh.core.CoreException
import io.github.mtdb.passmesh.core.CoreFailure
import io.github.mtdb.passmesh.core.JoinCandidate
import io.github.mtdb.passmesh.core.Reader
import io.github.mtdb.passmesh.core.ReaderDevice
import io.github.mtdb.passmesh.core.UnlockedKey
import io.github.mtdb.passmesh.core.VerifiedField
import io.github.mtdb.passmesh.keys.BiometricUnlockStore
import io.github.mtdb.passmesh.keys.DeviceFiles
import io.github.mtdb.passmesh.keys.SessionDeadline
import java.io.File
import java.util.concurrent.Executors

private val stateWorker = Executors.newSingleThreadExecutor()
private val stateMainHandler = Handler(Looper.getMainLooper())
internal const val DEFAULT_RETENTION_MILLIS = 5 * 60 * 1000L
internal const val RETENTION_PREFERENCE = "sk_retention_millis"
internal val retentionOptions =
    listOf(
        0L to R.string.retention_zero,
        60_000L to R.string.retention_one_minute,
        DEFAULT_RETENTION_MILLIS to R.string.retention_five_minutes,
        15 * 60 * 1000L to R.string.retention_fifteen_minutes,
    )

internal fun <T> runWork(block: () -> T, done: (Result<T>) -> Unit) {
    stateWorker.execute {
        val result = runCatching(block)
        stateMainHandler.post { done(result) }
    }
}

internal data class RepositoryMoveResult(val device: ReaderDevice, val error: Throwable?)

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

internal data class UnlockedAction(val key: UnlockedKey?, val result: SecretActionResult)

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
                val value = field.text(System.currentTimeMillis() / 1000)
                SecretActionResult.CopyValue(value, field.isOtp && value.isEmpty())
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

@Stable
internal class HomeState(context: Context) {
    private val context = context.applicationContext
    val files = DeviceFiles(context.noBackupFilesDir)
    val biometricStore =
        BiometricUnlockStore(File(files.directory, "sk.biometric"), "passmesh.sk-biometric")
    val preferences = context.getSharedPreferences("settings", Context.MODE_PRIVATE)

    var busy by mutableStateOf(true)
    var message by mutableStateOf<Int?>(null)
    var device by mutableStateOf<ReaderDevice?>(null)
    var joined by mutableStateOf(false)
    var biometricEnabled by mutableStateOf(false)
    var request by mutableStateOf<String?>(null)
    var requestCode by mutableStateOf<String?>(null)
    var index by mutableStateOf<CatalogIndex?>(null)
    val navigation = HomeNavigation(onLeaveEntry = ::lock)
    var showReenrollConfirmation by mutableStateOf(false)
    var retiredDeviceID by mutableStateOf<String?>(null)
    var cacheEpoch by mutableIntStateOf(0)
    var retentionMillis by mutableLongStateOf(readRetention())
    var unlocked by mutableStateOf<UnlockedKey?>(null)
    val session = SessionDeadline { SystemClock.elapsedRealtime() }
    private val operationEpoch = OperationEpoch()
    var revealed by mutableStateOf<Map<String, VerifiedField>>(emptyMap())
    var storedText by mutableStateOf<String?>(null)

    fun showError(error: Throwable) {
        message =
            when ((error as? CoreException)?.failure) {
                CoreFailure.PASSPHRASE -> R.string.error_passphrase
                CoreFailure.DEPLOY_KEY_REFUSED -> R.string.error_refused
                CoreFailure.NOT_APPROVED -> R.string.error_not_approved
                CoreFailure.REVOKED -> R.string.error_revoked
                CoreFailure.HOST_KEY -> R.string.error_host_key
                CoreFailure.OTHER_MASTER -> R.string.error_master
                CoreFailure.VERIFICATION -> R.string.error_verification
                CoreFailure.OFFLINE -> R.string.error_offline
                CoreFailure.UNSUPPORTED -> R.string.error_unsupported
                CoreFailure.CONNECTION -> R.string.error_connection
                CoreFailure.STORED_FORMAT -> R.string.error_stored_format
                else -> R.string.error_generic
            }
    }

    fun lock() {
        val oldKey = unlocked
        operationEpoch.invalidate()
        unlocked = null
        session.lock()
        revealed.values.forEach(VerifiedField::forget)
        revealed = emptyMap()
        storedText = null
        if (oldKey != null) stateWorker.execute { oldKey.wipe() }
    }

    fun startNewEnrollment() {
        lock()
        busy = true
        runWork({
            val oldDeviceID = device?.status()?.id.orEmpty()
            biometricStore.delete()
            files.delete()
            oldDeviceID
        }) { result ->
            busy = false
            result
                .onSuccess {
                    retiredDeviceID = it
                    device = null
                    joined = false
                    biometricEnabled = false
                    request = null
                    requestCode = null
                    index = null
                    navigation.reset()
                    message = R.string.reenroll_next_steps
                }
                .onFailure(::showError)
        }
    }

    fun dispose() {
        lock()
    }

    fun loadCatalog(target: ReaderDevice, ck: ByteArray) {
        try {
            target.open(ck)
            index = CatalogIndex(target.catalog().map { CatalogEntry(it.path, it.fields) })
            navigation.showCatalogRoot()
        } finally {
            ck.fill(0)
        }
    }

    fun initialize() {
        runWork({
            files.recover()
            val hasBiometricCopy = runCatching { biometricStore.hasCopy() }.getOrDefault(false)
            val startup =
                if (!files.exists()) null
                else
                    files.load().let { loaded ->
                        val isJoined = loaded.status().joined
                        val catalogOpened =
                            isJoined &&
                                runCatching { loadCatalog(loaded, files.loadCatalogKey()) }
                                    .isSuccess
                        Triple(loaded, isJoined, catalogOpened)
                    }
            hasBiometricCopy to startup
        }) { result ->
            busy = false
            result
                .onSuccess { (hasBiometricCopy, startup) ->
                    biometricEnabled = hasBiometricCopy
                    device = startup?.first
                    joined = startup?.second == true
                    if (startup?.first != null && !joined) {
                        request = runCatching { startup.first.request() }.getOrNull()
                        requestCode = runCatching { startup.first.requestCode() }.getOrNull()
                    }
                    if (startup?.second == true && !startup.third) message = R.string.error_offline
                }
                .onFailure(::showError)
        }
    }

    fun enroll(name: String, group: String, passphrase: ByteArray) {
        busy = true
        runWork({ files.enroll(name, group, passphrase) }) { result ->
            passphrase.fill(0)
            busy = false
            result
                .onSuccess { enrolled ->
                    device = enrolled
                    request = enrolled.request()
                    requestCode = enrolled.requestCode()
                }
                .onFailure(::showError)
        }
    }

    fun join(candidate: JoinCandidate) {
        val target = device ?: return
        busy = true
        runWork({
            val ck = files.loadCatalogKey()
            try {
                target.join(candidate, ck)
                target
            } finally {
                ck.fill(0)
            }
        }) { result ->
            result
                .onSuccess { joinedDevice ->
                    device = joinedDevice
                    joined = true
                    runWork({
                        loadCatalog(joinedDevice, files.loadCatalogKey())
                        joinedDevice
                    }) { loaded ->
                        busy = false
                        loaded.onFailure(::showError)
                    }
                }
                .onFailure { error ->
                    busy = false
                    showError(error)
                }
        }
    }

    fun sync() {
        val target = device ?: return
        busy = true
        runWork({
            val ck = files.loadCatalogKey()
            try {
                target.sync(ck)
            } finally {
                ck.fill(0)
            }
            loadCatalog(target, files.loadCatalogKey())
        }) { result ->
            busy = false
            cacheEpoch++
            result.onFailure(::showError)
        }
    }

    fun clearCache() {
        val target = device ?: return
        busy = true
        runWork({ target.clearCache() }) { result ->
            busy = false
            cacheEpoch++
            index = null
            result.onFailure(::showError)
        }
    }

    fun moveManual(address: String, host: ConfirmedHost) {
        val target = device ?: return
        busy = true
        runWork(
            {
                try {
                    target.setAddress(address, host)
                    val ck = files.loadCatalogKey()
                    try {
                        target.sync(ck)
                    } finally {
                        ck.fill(0)
                    }
                    loadCatalog(target, files.loadCatalogKey())
                    RepositoryMoveResult(target, null)
                } catch (error: Exception) {
                    RepositoryMoveResult(runCatching { files.load() }.getOrDefault(target), error)
                }
            },
            ::finishMove,
        )
    }

    fun moveCode(candidate: JoinCandidate) {
        val target = device ?: return
        busy = true
        runWork(
            {
                try {
                    val ck = files.loadCatalogKey()
                    try {
                        target.join(candidate, ck)
                    } finally {
                        ck.fill(0)
                    }
                    loadCatalog(target, files.loadCatalogKey())
                    RepositoryMoveResult(target, null)
                } catch (error: Exception) {
                    RepositoryMoveResult(runCatching { files.load() }.getOrDefault(target), error)
                }
            },
            ::finishMove,
        )
    }

    private fun finishMove(outcome: Result<RepositoryMoveResult>) {
        busy = false
        outcome
            .onSuccess { moved ->
                device = moved.device
                if (moved.error == null) {
                    cacheEpoch++
                    navigation.showStatus = false
                } else showError(moved.error)
            }
            .onFailure(::showError)
    }

    fun passphraseAction(entryPath: String, passphrase: ByteArray, action: SecretAction) {
        val operationToken = operationEpoch.capture()
        busy = true
        runWork({
            try {
                val key = Reader.unlock(files.directory.path, passphrase)
                try {
                    val result =
                        performSecretAction(
                            device ?: error("Device is unavailable"),
                            entryPath,
                            key,
                            action,
                        )
                    UnlockedAction(if (retentionMillis == 0L) null else key, result).also {
                        if (retentionMillis == 0L) key.wipe()
                    }
                } catch (error: Exception) {
                    key.wipe()
                    throw error
                }
            } finally {
                passphrase.fill(0)
            }
        }) { result ->
            busy = false
            cacheEpoch++
            result
                .onSuccess { completed -> finishSecretAction(operationToken, entryPath, completed) }
                .onFailure(::showError)
        }
    }

    private fun finishSecretAction(
        operationToken: Long,
        entryPath: String,
        completed: UnlockedAction,
    ) {
        deliverIfCurrent(
            operationEpoch,
            operationToken,
            { navigation.selected?.path == entryPath },
            completed,
            deliver = { action ->
                action.key?.let { key ->
                    unlocked?.wipe()
                    unlocked = key
                    session.unlock(retentionMillis)
                }
                showActionResult(context, action.result)
            },
            discard = { action ->
                action.key?.wipe()
                forgetActionResult(action.result)
            },
        )
    }

    fun reveal(field: String, entryPath: String) {
        val key = unlocked
        if (key == null || !session.isValid()) {
            lock()
            message = R.string.unlock_again
            return
        }
        val operationToken = operationEpoch.capture()
        busy = true
        runWork({ device?.field(entryPath, field, key) ?: error("Device is unavailable") }) { result
            ->
            busy = false
            cacheEpoch++
            result
                .onSuccess { value ->
                    deliverIfCurrent(
                        operationEpoch,
                        operationToken,
                        { unlocked === key && session.isValid() },
                        value,
                        deliver = { revealed = revealed + (field to it) },
                        discard = VerifiedField::forget,
                    )
                    if (!session.isValid()) lock()
                }
                .onFailure(::showError)
        }
    }

    fun hide(field: String) {
        revealed[field]?.forget()
        revealed = revealed - field
    }

    fun copy(field: String, entryPath: String) {
        val key = unlocked
        if (key == null || !session.isValid()) {
            lock()
            message = R.string.unlock_again
            return
        }
        revealed[field]?.let { value ->
            copyVerifiedField(value)
            return
        }
        val operationToken = operationEpoch.capture()
        busy = true
        runWork({ device?.field(entryPath, field, key) ?: error("Device is unavailable") }) { result
            ->
            busy = false
            cacheEpoch++
            result
                .onSuccess { value ->
                    deliverIfCurrent(
                        operationEpoch,
                        operationToken,
                        { unlocked === key && session.isValid() },
                        value,
                        deliver = { fetched ->
                            try {
                                copyVerifiedField(fetched)
                            } finally {
                                fetched.forget()
                            }
                        },
                        discard = VerifiedField::forget,
                    )
                    if (!session.isValid()) lock()
                }
                .onFailure(::showError)
        }
    }

    private fun copyVerifiedField(field: VerifiedField) {
        val value = field.text(System.currentTimeMillis() / 1000)
        if (field.isOtp && value.isEmpty()) {
            message = R.string.invalid_otp
        } else {
            ClipboardExpiry.copy(context, value, sensitive = true)
            Toast.makeText(context, R.string.copied, Toast.LENGTH_SHORT).show()
        }
    }

    fun showStored() {
        val key = unlocked
        if (key == null || !session.isValid()) {
            lock()
            message = R.string.unlock_again
            return
        }
        val path = navigation.selected?.path ?: return
        val operationToken = operationEpoch.capture()
        busy = true
        runWork({ device?.storedText(path, key) ?: error("Device is unavailable") }) { result ->
            busy = false
            cacheEpoch++
            result
                .onSuccess { bytes ->
                    deliverIfCurrent(
                        operationEpoch,
                        operationToken,
                        { unlocked === key && session.isValid() },
                        bytes,
                        deliver = {
                            storedText = it.toString(Charsets.UTF_8)
                            it.fill(0)
                        },
                        discard = { it.fill(0) },
                    )
                    if (!session.isValid()) lock()
                }
                .onFailure(::showError)
        }
    }

    fun hideStored() {
        storedText = null
    }

    fun biometricUnlock(
        entryPath: String,
        action: SecretAction,
        title: String,
        finish: (Boolean) -> Unit,
    ) {
        val operationToken = operationEpoch.capture()
        busy = true
        runWork({ biometricStore.prepareUnlock() }) { result ->
            result
                .onSuccess { cipher ->
                    authenticateBiometric(
                        context,
                        title,
                        cipher,
                        onAuthenticated = { authenticated ->
                            decryptBiometricCopy(authenticated) { keyResult ->
                                keyResult
                                    .onSuccess { key ->
                                        if (!operationEpoch.isCurrent(operationToken)) {
                                            runWork({ key.wipe() }) {
                                                busy = false
                                                finish(false)
                                            }
                                        } else
                                            performBiometricAction(
                                                entryPath,
                                                action,
                                                operationToken,
                                                key,
                                                finish,
                                            )
                                    }
                                    .onFailure { error ->
                                        busy = false
                                        biometricStore.delete()
                                        biometricEnabled = false
                                        showError(error)
                                        finish(false)
                                    }
                            }
                        },
                        onFailure = {
                            busy = false
                            finish(false)
                        },
                    )
                }
                .onFailure { error ->
                    busy = false
                    biometricStore.delete()
                    biometricEnabled = false
                    showError(error)
                    finish(false)
                }
        }
    }

    private fun decryptBiometricCopy(
        cipher: javax.crypto.Cipher,
        done: (Result<UnlockedKey>) -> Unit,
    ) {
        runWork(
            {
                val serialized = biometricStore.unlockAfterAuthentication(cipher)
                try {
                    Reader.keyFromBytes(serialized)
                } finally {
                    serialized.fill(0)
                }
            },
            done,
        )
    }

    private fun performBiometricAction(
        entryPath: String,
        action: SecretAction,
        operationToken: Long,
        key: UnlockedKey,
        finish: (Boolean) -> Unit,
    ) {
        runWork({
            try {
                val target = device ?: error("Device is unavailable")
                val secretResult = performSecretAction(target, entryPath, key, action)
                UnlockedAction(if (retentionMillis == 0L) null else key, secretResult).also {
                    if (retentionMillis == 0L) key.wipe()
                }
            } catch (error: Exception) {
                key.wipe()
                throw error
            }
        }) { actionResult ->
            busy = false
            cacheEpoch++
            actionResult
                .onSuccess { completed ->
                    deliverIfCurrent(
                        operationEpoch,
                        operationToken,
                        { navigation.selected?.path == entryPath },
                        completed,
                        deliver = { action ->
                            action.key?.let {
                                unlocked = it
                                session.unlock(retentionMillis)
                            }
                            showActionResult(context, action.result)
                            finish(true)
                        },
                        discard = { action ->
                            action.key?.wipe()
                            forgetActionResult(action.result)
                            finish(false)
                        },
                    )
                }
                .onFailure { error ->
                    showError(error)
                    finish(false)
                }
        }
    }

    fun enableBiometric(passphrase: ByteArray, title: String) {
        busy = true
        runWork({ prepareBiometricSetup(passphrase) }) { setupResult ->
            passphrase.fill(0)
            setupResult
                .onSuccess { (cipher, serialized) -> saveBiometricCopy(cipher, serialized, title) }
                .onFailure { error -> deleteBiometricAfterFailure(error) }
        }
    }

    private fun prepareBiometricSetup(passphrase: ByteArray): Pair<javax.crypto.Cipher, ByteArray> {
        val key = Reader.unlock(files.directory.path, passphrase)
        val serialized =
            try {
                key.serialize()
            } finally {
                key.wipe()
            }
        return try {
            biometricStore.prepareSetup() to serialized
        } catch (error: Exception) {
            serialized.fill(0)
            throw error
        }
    }

    private fun saveBiometricCopy(
        cipher: javax.crypto.Cipher,
        serialized: ByteArray,
        title: String,
    ) {
        authenticateBiometric(
            context,
            title,
            cipher,
            onAuthenticated = { authenticated ->
                runWork({ biometricStore.saveAfterAuthentication(authenticated, serialized) }) {
                    saved ->
                    serialized.fill(0)
                    saved
                        .onSuccess { biometricEnabled = true }
                        .onFailure { error -> deleteBiometricAfterFailure(error) }
                    if (saved.isSuccess) busy = false
                }
            },
            onFailure = {
                serialized.fill(0)
                runWork({ biometricStore.delete() }) { busy = false }
            },
        )
    }

    private fun deleteBiometricAfterFailure(error: Throwable) {
        runWork({ biometricStore.delete() }) {
            busy = false
            showError(error)
        }
    }

    fun disableBiometric() {
        busy = true
        runWork({ biometricStore.delete() }) { result ->
            busy = false
            result.onSuccess { biometricEnabled = false }.onFailure(::showError)
        }
    }

    fun changeRetention(timeoutMillis: Long) {
        if (timeoutMillis < retentionMillis) {
            session.tighten(timeoutMillis)
            if (unlocked != null && !session.isValid()) lock()
        }
        retentionMillis = timeoutMillis
        preferences.edit { putLong(RETENTION_PREFERENCE, timeoutMillis) }
    }

    fun showActionResult(context: Context, result: SecretActionResult) {
        when (result) {
            is SecretActionResult.FieldValue -> {
                revealed[result.field]?.forget()
                revealed = revealed + (result.field to result.value)
            }
            is SecretActionResult.CopyValue -> {
                if (result.invalidOtp) {
                    message = R.string.invalid_otp
                } else {
                    ClipboardExpiry.copy(context, result.value, sensitive = true)
                    Toast.makeText(context, R.string.copied, Toast.LENGTH_SHORT).show()
                }
            }
            is SecretActionResult.StoredValue -> {
                storedText = result.bytes.toString(Charsets.UTF_8)
                result.bytes.fill(0)
            }
        }
    }

    private fun readRetention(): Long {
        val stored = preferences.getLong(RETENTION_PREFERENCE, DEFAULT_RETENTION_MILLIS)
        return stored.takeIf { candidate -> retentionOptions.any { it.first == candidate } }
            ?: DEFAULT_RETENTION_MILLIS
    }
}
