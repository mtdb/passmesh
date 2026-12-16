package io.github.mtdb.passmesh.ui

import android.content.Context
import android.content.Intent
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.widget.Toast
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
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
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

private val worker = Executors.newSingleThreadExecutor()
private val mainHandler = Handler(Looper.getMainLooper())
private const val DEFAULT_RETENTION_MILLIS = 5 * 60 * 1000L
private const val RETENTION_PREFERENCE = "sk_retention_millis"
private val retentionOptions =
    listOf(
        0L to R.string.retention_zero,
        60_000L to R.string.retention_one_minute,
        DEFAULT_RETENTION_MILLIS to R.string.retention_five_minutes,
        15 * 60 * 1000L to R.string.retention_fifteen_minutes,
    )

private fun <T> runWork(block: () -> T, done: (Result<T>) -> Unit) {
    worker.execute {
        val result = runCatching(block)
        mainHandler.post { done(result) }
    }
}

private data class RepositoryMoveResult(
    val device: ReaderDevice,
    val error: Throwable?,
)

private sealed interface SecretAction {
    data class Reveal(val field: String) : SecretAction

    data class Copy(val field: String) : SecretAction

    data object ShowStored : SecretAction
}

private sealed interface SecretActionResult {
    data class FieldValue(val field: String, val value: VerifiedField) : SecretActionResult

    data class CopyValue(val value: String, val invalidOtp: Boolean) : SecretActionResult

    data class StoredValue(val bytes: ByteArray) : SecretActionResult
}

private data class UnlockedAction(
    val key: UnlockedKey?,
    val result: SecretActionResult,
)

private fun performSecretAction(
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

private fun forgetActionResult(result: SecretActionResult) {
    when (result) {
        is SecretActionResult.FieldValue -> result.value.forget()
        is SecretActionResult.StoredValue -> result.bytes.fill(0)
        is SecretActionResult.CopyValue -> Unit
    }
}

@Composable
fun HomeScreen() {
    val context = LocalContext.current
    val preferences = remember {
        context.getSharedPreferences("settings", Context.MODE_PRIVATE)
    }
    val unlockTitle = stringResource(R.string.unlock_title)
    val enableBiometricTitle = stringResource(R.string.enable_biometric)
    val busyDescription = stringResource(R.string.operation_in_progress)
    val files = remember { DeviceFiles(context.noBackupFilesDir) }
    val biometricStore = remember {
        BiometricUnlockStore(File(files.directory, "sk.biometric"), "passmesh.sk-biometric")
    }
    var busy by remember { mutableStateOf(true) }
    var message by remember { mutableStateOf<Int?>(null) }
    var device by remember { mutableStateOf<ReaderDevice?>(null) }
    var joined by remember { mutableStateOf(false) }
    var biometricEnabled by remember { mutableStateOf(false) }
    var request by remember { mutableStateOf<String?>(null) }
    var requestCode by remember { mutableStateOf<String?>(null) }
    var index by remember { mutableStateOf<CatalogIndex?>(null) }
    var currentFolder by remember { mutableStateOf("") }
    var query by remember { mutableStateOf("") }
    var selected by remember { mutableStateOf<CatalogEntry?>(null) }
    var showStatus by remember { mutableStateOf(false) }
    var showReenrollConfirmation by remember { mutableStateOf(false) }
    var retiredDeviceID by remember { mutableStateOf<String?>(null) }
    var cacheEpoch by remember { mutableIntStateOf(0) }
    var retentionMillis by
        remember(preferences) {
            val stored = preferences.getLong(RETENTION_PREFERENCE, DEFAULT_RETENTION_MILLIS)
            mutableLongStateOf(
                stored.takeIf { candidate -> retentionOptions.any { it.first == candidate } }
                    ?: DEFAULT_RETENTION_MILLIS
            )
        }
    var unlocked by remember { mutableStateOf<UnlockedKey?>(null) }
    val session = remember { SessionDeadline { SystemClock.elapsedRealtime() } }
    var sessionEpoch by remember { mutableLongStateOf(0L) }
    var revealed by remember { mutableStateOf<Map<String, VerifiedField>>(emptyMap()) }
    var storedText by remember { mutableStateOf<String?>(null) }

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
        sessionEpoch++
        unlocked = null
        session.lock()
        revealed.values.forEach(VerifiedField::forget)
        revealed = emptyMap()
        storedText = null
        if (oldKey != null) worker.execute { oldKey.wipe() }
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
                    currentFolder = ""
                    query = ""
                    selected = null
                    showStatus = false
                    message = R.string.reenroll_next_steps
                }
                .onFailure(::showError)
        }
    }

    val activeKey by androidx.compose.runtime.rememberUpdatedState(unlocked)
    DisposableEffect(Unit) {
        onDispose {
            sessionEpoch++
            activeKey?.let { key -> worker.execute { key.wipe() } }
            revealed.values.forEach(VerifiedField::forget)
        }
    }

    fun loadCatalog(target: ReaderDevice, ck: ByteArray) {
        try {
            target.open(ck)
            index = CatalogIndex(target.catalog().map { CatalogEntry(it.path, it.fields) })
            currentFolder = ""
            query = ""
            selected = null
        } finally {
            ck.fill(0)
        }
    }

    LaunchedEffect(Unit) {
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
                .onSuccess { (hasBiometricCopy, loadedState) ->
                    biometricEnabled = hasBiometricCopy
                    device = loadedState?.first
                    joined = loadedState?.second == true
                    if (loadedState?.first != null && !joined) {
                        request = runCatching { loadedState.first.request() }.getOrNull()
                        requestCode = runCatching { loadedState.first.requestCode() }.getOrNull()
                    }
                    if (loadedState?.second == true && !loadedState.third) {
                        message = R.string.error_offline
                    }
                }
                .onFailure(::showError)
        }
    }

    LaunchedEffect(unlocked) {
        while (unlocked != null) {
            if (!session.isValid()) {
                lock()
                break
            }
            kotlinx.coroutines.delay(250)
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

    fun showActionResult(result: SecretActionResult) {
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

    Scaffold { padding ->
        Column(
            Modifier.fillMaxSize().padding(padding).padding(20.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text(stringResource(R.string.app_name), style = MaterialTheme.typography.headlineMedium)
            message?.let {
                Text(
                    if (it == R.string.reenroll_next_steps) {
                        stringResource(it, retiredDeviceID.orEmpty())
                    } else {
                        stringResource(it)
                    },
                    color = MaterialTheme.colorScheme.error,
                    modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                )
                if (it == R.string.error_revoked && device != null) {
                    TextButton(
                        onClick = { showReenrollConfirmation = true },
                        enabled = !busy,
                    ) {
                        Text(stringResource(R.string.new_enrollment))
                    }
                }
            }
            if (busy) {
                CircularProgressIndicator(
                    modifier =
                        Modifier.semantics {
                            contentDescription = busyDescription
                        }
                )
            } else if (device == null) {
                EnrollmentForm(
                    onEnroll = { name, phrase ->
                        busy = true
                        runWork({ files.enroll(name, phrase) }) { result ->
                            phrase.fill(0)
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
                )
            } else if (index == null && !joined) {
                PendingScreen(
                    request = request.orEmpty(),
                    requestCode = requestCode.orEmpty(),
                    onCopy = { copyRequest(context, request.orEmpty()) },
                    onShare = { shareRequest(context, request.orEmpty()) },
                    busy = busy,
                    onJoin = { candidate ->
                        busy = true
                        runWork({
                            val ck = files.loadCatalogKey()
                            try {
                                device!!.join(candidate, ck)
                                device!!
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
                    },
                    onError = ::showError,
                )
            } else if (index == null && joined) {
                SyncRequiredScreen(
                    busy = busy,
                    onReenroll = { showReenrollConfirmation = true },
                    onSync = {
                        busy = true
                        runWork({
                            val ck = files.loadCatalogKey()
                            try {
                                device!!.sync(ck)
                            } finally {
                                ck.fill(0)
                            }
                            loadCatalog(device!!, files.loadCatalogKey())
                        }) { result ->
                            busy = false
                            result.onSuccess { joined = true }.onFailure(::showError)
                        }
                    },
                )
            } else if (showStatus) {
                StatusScreen(
                    device = device!!,
                    locked = unlocked == null,
                    busy = busy,
                    cacheEpoch = cacheEpoch,
                    retentionMillis = retentionMillis,
                    onBack = { showStatus = false },
                    onReenroll = { showReenrollConfirmation = true },
                    onRetentionChanged = ::changeRetention,
                    onMoveManual = { address, host ->
                        busy = true
                        runWork({
                            val target = device!!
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
                                RepositoryMoveResult(
                                    runCatching { files.load() }.getOrDefault(target),
                                    error,
                                )
                            }
                        }) { outcome ->
                            busy = false
                            outcome
                                .onSuccess { moved ->
                                    device = moved.device
                                    if (moved.error == null) {
                                        cacheEpoch++
                                        showStatus = false
                                    } else showError(moved.error)
                                }
                                .onFailure(::showError)
                        }
                    },
                    onMoveCode = { candidate ->
                        busy = true
                        runWork({
                            val target = device!!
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
                                RepositoryMoveResult(
                                    runCatching { files.load() }.getOrDefault(target),
                                    error,
                                )
                            }
                        }) { outcome ->
                            busy = false
                            outcome
                                .onSuccess { moved ->
                                    device = moved.device
                                    if (moved.error == null) {
                                        cacheEpoch++
                                        showStatus = false
                                    } else showError(moved.error)
                                }
                                .onFailure(::showError)
                        }
                    },
                    onError = ::showError,
                    onClear = {
                        busy = true
                        runWork({ device!!.clearCache() }) { result ->
                            busy = false
                            cacheEpoch++
                            index = null
                            result.onFailure(::showError)
                        }
                    },
                )
            } else if (selected == null) {
                CatalogScreen(
                    index = index!!,
                    folder = currentFolder,
                    query = query,
                    onQuery = { query = it },
                    onFolder = { currentFolder = it },
                    onEntry = { selected = it },
                    onLock = ::lock,
                    busy = busy,
                    device = device!!,
                    cacheEpoch = cacheEpoch,
                    onStatus = { showStatus = true },
                    onSync = {
                        busy = true
                        runWork({
                            val ck = files.loadCatalogKey()
                            try {
                                device!!.sync(ck)
                            } finally {
                                ck.fill(0)
                            }
                            loadCatalog(device!!, files.loadCatalogKey())
                        }) { result ->
                            busy = false
                            cacheEpoch++
                            result.onFailure(::showError)
                        }
                    },
                )
            } else {
                EntryScreen(
                    entry = selected!!,
                    unlocked = unlocked != null,
                    retentionMillis = retentionMillis,
                    revealed = revealed,
                    busy = busy,
                    onBack = {
                        lock()
                        selected = null
                    },
                    onUnlock = { passphrase, action ->
                        val actionEpoch = sessionEpoch
                        val entryPath = selected!!.path
                        busy = true
                        runWork({
                            try {
                                val key = Reader.unlock(files.directory.path, passphrase)
                                try {
                                    val result =
                                        performSecretAction(device!!, entryPath, key, action)
                                    UnlockedAction(
                                            if (retentionMillis == 0L) null else key,
                                            result,
                                        )
                                        .also { if (retentionMillis == 0L) key.wipe() }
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
                                .onSuccess { completed ->
                                    if (
                                        sessionEpoch == actionEpoch && selected?.path == entryPath
                                    ) {
                                        completed.key?.let { key ->
                                            unlocked?.wipe()
                                            unlocked = key
                                            session.unlock(retentionMillis)
                                        }
                                        showActionResult(completed.result)
                                    } else {
                                        completed.key?.wipe()
                                        forgetActionResult(completed.result)
                                    }
                                }
                                .onFailure(::showError)
                        }
                    },
                    onReveal = { field ->
                        val key = unlocked
                        if (key == null || !session.isValid()) {
                            lock()
                            message = R.string.unlock_again
                        } else {
                            val actionEpoch = sessionEpoch
                            busy = true
                            runWork({ device!!.field(selected!!.path, field, key) }) { result ->
                                busy = false
                                cacheEpoch++
                                result
                                    .onSuccess { bytes ->
                                        if (
                                            sessionEpoch == actionEpoch &&
                                                unlocked === key &&
                                                session.isValid()
                                        ) {
                                            revealed = revealed + (field to bytes)
                                        } else {
                                            bytes.forget()
                                        }
                                        if (!session.isValid()) lock()
                                    }
                                    .onFailure(::showError)
                            }
                        }
                    },
                    onHide = {
                        revealed[it]?.forget()
                        revealed = revealed - it
                    },
                    onCopy = { field ->
                        if (unlocked == null || !session.isValid()) {
                            lock()
                            message = R.string.unlock_again
                        } else
                            revealed[field]?.let { value ->
                                val currentValue = value.text(System.currentTimeMillis() / 1000)
                                if (value.isOtp && currentValue.isEmpty()) {
                                    message = R.string.invalid_otp
                                } else {
                                    ClipboardExpiry.copy(context, currentValue, sensitive = true)
                                    Toast.makeText(context, R.string.copied, Toast.LENGTH_SHORT)
                                        .show()
                                }
                            }
                    },
                    storedText = storedText,
                    onStored = {
                        val key = unlocked
                        if (key == null || !session.isValid()) {
                            lock()
                            message = R.string.unlock_again
                        } else {
                            val actionEpoch = sessionEpoch
                            busy = true
                            runWork({ device!!.storedText(selected!!.path, key) }) { result ->
                                busy = false
                                cacheEpoch++
                                result
                                    .onSuccess { bytes ->
                                        if (
                                            sessionEpoch == actionEpoch &&
                                                unlocked === key &&
                                                session.isValid()
                                        ) {
                                            storedText = bytes.toString(Charsets.UTF_8)
                                        }
                                        bytes.fill(0)
                                        if (!session.isValid()) lock()
                                    }
                                    .onFailure(::showError)
                            }
                        }
                    },
                    biometricEnabled = biometricEnabled,
                    onBiometricUnlock = { action, finishPrompt ->
                        val actionEpoch = sessionEpoch
                        val entryPath = selected!!.path
                        busy = true
                        runWork({ biometricStore.prepareUnlock() }) { result ->
                            result
                                .onSuccess { cipher ->
                                    authenticateBiometric(
                                        context,
                                        unlockTitle,
                                        cipher,
                                        onAuthenticated = { authenticatedCipher ->
                                            runWork({
                                                val serialized =
                                                    biometricStore.unlockAfterAuthentication(
                                                        authenticatedCipher
                                                    )
                                                try {
                                                    Reader.keyFromBytes(serialized)
                                                } finally {
                                                    serialized.fill(0)
                                                }
                                            }) { unlockedResult ->
                                                unlockedResult
                                                    .onSuccess { key ->
                                                        if (sessionEpoch != actionEpoch) {
                                                            worker.execute { key.wipe() }
                                                            busy = false
                                                            finishPrompt(false)
                                                        } else {
                                                            runWork({
                                                                try {
                                                                    val secretResult =
                                                                        performSecretAction(
                                                                            device!!,
                                                                            entryPath,
                                                                            key,
                                                                            action,
                                                                        )
                                                                    UnlockedAction(
                                                                            if (
                                                                                retentionMillis ==
                                                                                    0L
                                                                            )
                                                                                null
                                                                            else key,
                                                                            secretResult,
                                                                        )
                                                                        .also {
                                                                            if (
                                                                                retentionMillis ==
                                                                                    0L
                                                                            )
                                                                                key.wipe()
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
                                                                        if (
                                                                            sessionEpoch ==
                                                                                actionEpoch &&
                                                                                selected?.path ==
                                                                                    entryPath
                                                                        ) {
                                                                            completed.key?.let {
                                                                                unlocked = it
                                                                                session.unlock(
                                                                                    retentionMillis
                                                                                )
                                                                            }
                                                                            showActionResult(
                                                                                completed.result
                                                                            )
                                                                            finishPrompt(true)
                                                                        } else {
                                                                            completed.key?.wipe()
                                                                            forgetActionResult(
                                                                                completed.result
                                                                            )
                                                                            finishPrompt(false)
                                                                        }
                                                                    }
                                                                    .onFailure {
                                                                        showError(it)
                                                                        finishPrompt(false)
                                                                    }
                                                            }
                                                        }
                                                    }
                                                    .onFailure { error ->
                                                        busy = false
                                                        biometricStore.delete()
                                                        biometricEnabled = false
                                                        showError(error)
                                                        finishPrompt(false)
                                                    }
                                            }
                                        },
                                        onFailure = {
                                            busy = false
                                            finishPrompt(false)
                                        },
                                    )
                                }
                                .onFailure { error ->
                                    busy = false
                                    biometricStore.delete()
                                    biometricEnabled = false
                                    showError(error)
                                    finishPrompt(false)
                                }
                        }
                    },
                    onEnableBiometric = { passphrase ->
                        busy = true
                        runWork({
                            val key = Reader.unlock(files.directory.path, passphrase)
                            val serialized =
                                try {
                                    key.serialize()
                                } finally {
                                    key.wipe()
                                }
                            try {
                                biometricStore.prepareSetup() to serialized
                            } catch (error: Exception) {
                                serialized.fill(0)
                                throw error
                            }
                        }) { setupResult ->
                            passphrase.fill(0)
                            setupResult
                                .onSuccess { (cipher, serialized) ->
                                    authenticateBiometric(
                                        context,
                                        enableBiometricTitle,
                                        cipher,
                                        onAuthenticated = { authenticatedCipher ->
                                            runWork({
                                                biometricStore.saveAfterAuthentication(
                                                    authenticatedCipher,
                                                    serialized,
                                                )
                                            }) { saved ->
                                                serialized.fill(0)
                                                saved
                                                    .onSuccess { biometricEnabled = true }
                                                    .onFailure { error ->
                                                        runWork({ biometricStore.delete() }) {
                                                            busy = false
                                                            showError(error)
                                                        }
                                                    }
                                                if (saved.isSuccess) busy = false
                                            }
                                        },
                                        onFailure = {
                                            serialized.fill(0)
                                            runWork({ biometricStore.delete() }) { busy = false }
                                        },
                                    )
                                }
                                .onFailure {
                                    val error = it
                                    runWork({ biometricStore.delete() }) {
                                        busy = false
                                        showError(error)
                                    }
                                }
                        }
                    },
                    onDisableBiometric = {
                        busy = true
                        runWork({ biometricStore.delete() }) { result ->
                            busy = false
                            result.onSuccess { biometricEnabled = false }.onFailure(::showError)
                        }
                    },
                )
            }
            if (showReenrollConfirmation) {
                AlertDialog(
                    onDismissRequest = { showReenrollConfirmation = false },
                    title = { Text(stringResource(R.string.new_enrollment)) },
                    text = { Text(stringResource(R.string.reenroll_warning)) },
                    confirmButton = {
                        TextButton(
                            onClick = {
                                showReenrollConfirmation = false
                                startNewEnrollment()
                            }
                        ) {
                            Text(stringResource(R.string.new_enrollment))
                        }
                    },
                    dismissButton = {
                        TextButton(onClick = { showReenrollConfirmation = false }) {
                            Text(stringResource(R.string.cancel))
                        }
                    },
                )
            }
        }
    }
}

@Composable
private fun EnrollmentForm(onEnroll: (String, ByteArray) -> Unit) {
    val model = android.os.Build.MODEL.orEmpty()
    val defaultName = if (model.isBlank()) stringResource(R.string.default_device_name) else model
    var name by remember(defaultName) { mutableStateOf(defaultName) }
    var passphrase by remember { mutableStateOf("") }
    var confirmation by remember { mutableStateOf("") }
    Text(stringResource(R.string.join_intro))
    OutlinedTextField(
        name,
        { name = it },
        label = { Text(stringResource(R.string.device_name)) },
        modifier = Modifier.fillMaxWidth(),
    )
    OutlinedTextField(
        passphrase,
        { passphrase = it },
        label = { Text(stringResource(R.string.passphrase)) },
        modifier = Modifier.fillMaxWidth(),
        visualTransformation = PasswordVisualTransformation(),
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
    )
    OutlinedTextField(
        confirmation,
        { confirmation = it },
        label = { Text(stringResource(R.string.confirm_passphrase)) },
        modifier = Modifier.fillMaxWidth(),
        visualTransformation = PasswordVisualTransformation(),
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
    )
    Button(
        onClick = {
            if (passphrase.isNotEmpty() && passphrase == confirmation) {
                val bytes = passphrase.toByteArray()
                passphrase = ""
                confirmation = ""
                onEnroll(name.ifBlank { defaultName }, bytes)
            }
        },
        enabled = passphrase.isNotEmpty() && passphrase == confirmation,
    ) {
        Text(stringResource(R.string.create_request))
    }
}

@Composable
private fun PendingScreen(
    request: String,
    requestCode: String,
    onCopy: () -> Unit,
    onShare: () -> Unit,
    busy: Boolean,
    onJoin: (io.github.mtdb.passmesh.core.JoinCandidate) -> Unit,
    onError: (Throwable) -> Unit,
) {
    val context = LocalContext.current
    var joinCode by remember { mutableStateOf("") }
    var manual by remember { mutableStateOf(false) }
    var address by remember { mutableStateOf("") }
    var masterFingerprint by remember { mutableStateOf("") }
    var hostFingerprint by remember { mutableStateOf<String?>(null) }
    var confirmedHost by remember {
        mutableStateOf<io.github.mtdb.passmesh.core.ConfirmedHost?>(null)
    }
    var candidate by remember { mutableStateOf<io.github.mtdb.passmesh.core.JoinCandidate?>(null) }
    var scanning by remember { mutableStateOf(false) }
    Text(stringResource(R.string.request_code, requestCode))
    Text(request, style = MaterialTheme.typography.bodySmall)
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Button(onClick = onCopy) { Text(stringResource(R.string.copy_command)) }
        TextButton(onClick = onShare) { Text(stringResource(R.string.share_command)) }
    }
    Text(stringResource(R.string.approval_instructions))
    TextButton(
        onClick = {
            manual = !manual
            confirmedHost = null
            hostFingerprint = null
            candidate = null
        }
    ) {
        Text(stringResource(if (manual) R.string.use_join_code else R.string.enter_manually))
    }
    if (manual) {
        OutlinedTextField(
            address,
            {
                address = it
                confirmedHost = null
                hostFingerprint = null
                candidate = null
            },
            label = { Text(stringResource(R.string.repository_address)) },
            modifier = Modifier.fillMaxWidth(),
        )
        OutlinedTextField(
            masterFingerprint,
            {
                masterFingerprint = it
                candidate = null
            },
            label = { Text(stringResource(R.string.master_fingerprint)) },
            modifier = Modifier.fillMaxWidth(),
        )
        Button(
            onClick = {
                val testedAddress = address
                runWork({ Reader.probeHost(testedAddress) }) { result ->
                    result
                        .onSuccess { host ->
                            if (address == testedAddress) {
                                confirmedHost = host
                                hostFingerprint = host.fingerprint
                            }
                        }
                        .onFailure(onError)
                }
            },
            enabled = address.isNotBlank() && !busy,
        ) {
            Text(stringResource(R.string.check_host))
        }
        hostFingerprint?.let { Text(stringResource(R.string.host_fingerprint, it)) }
        Button(
            onClick = {
                val host = confirmedHost ?: return@Button
                val confirmedAddress = address
                runWork({ Reader.manualJoinCode(confirmedAddress, masterFingerprint, host) }) {
                    result ->
                    result
                        .onSuccess { if (address == confirmedAddress) candidate = it }
                        .onFailure(onError)
                }
            },
            enabled = confirmedHost != null && !busy,
        ) {
            Text(stringResource(R.string.review_repository))
        }
    } else {
        Button(onClick = { scanning = !scanning }) {
            Text(stringResource(if (scanning) R.string.hide_scanner else R.string.scan_code))
        }
        if (scanning)
            QrScanner { scanned ->
                joinCode = scanned
                scanning = false
            }
        OutlinedTextField(
            joinCode,
            {
                joinCode = it
                candidate = null
            },
            label = { Text(stringResource(R.string.join_code)) },
            modifier = Modifier.fillMaxWidth(),
            minLines = 3,
        )
        Button(
            onClick = {
                val code = joinCode
                runWork({ Reader.readJoinCode(code) }) { result ->
                    result.onSuccess { candidate = it }.onFailure(onError)
                }
            },
            enabled = joinCode.isNotBlank() && !busy,
        ) {
            Text(stringResource(R.string.review_repository))
        }
    }
    candidate?.let { preview ->
        Text(stringResource(R.string.repository_preview, preview.address))
        Text(stringResource(R.string.master_preview, preview.master.chunked(4).joinToString(" ")))
        Text(stringResource(R.string.host_keys_preview, preview.hostFingerprints))
        Button(onClick = { onJoin(preview) }, enabled = !busy) {
            Text(stringResource(R.string.confirm_join))
        }
    }
}

@Composable
private fun CatalogScreen(
    index: CatalogIndex,
    folder: String,
    query: String,
    onQuery: (String) -> Unit,
    onFolder: (String) -> Unit,
    onEntry: (CatalogEntry) -> Unit,
    onLock: () -> Unit,
    busy: Boolean,
    device: ReaderDevice,
    cacheEpoch: Int,
    onStatus: () -> Unit,
    onSync: () -> Unit,
) {
    var searchResult by
        remember(index) {
            mutableStateOf<Pair<String, List<CatalogEntry>>?>(null)
        }
    var searching by remember(index) { mutableStateOf(false) }
    LaunchedEffect(index, query) {
        if (query.isBlank()) {
            searchResult = null
            searching = false
        } else {
            val requestedQuery = query
            searching = true
            val matches = withContext(Dispatchers.Default) { index.search(requestedQuery) }
            if (query == requestedQuery) {
                searchResult = requestedQuery to matches
                searching = false
            }
        }
    }
    OutlinedTextField(
        query,
        onQuery,
        label = { Text(stringResource(R.string.search)) },
        modifier = Modifier.fillMaxWidth(),
    )
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        if (folder.isNotEmpty())
            TextButton(onClick = { onFolder(folder.substringBeforeLast('/', "")) }) {
                Text(stringResource(R.string.up))
            }
        TextButton(onClick = onSync, enabled = !busy) { Text(stringResource(R.string.sync)) }
        TextButton(onClick = onStatus) { Text(stringResource(R.string.status)) }
        TextButton(onClick = onLock) { Text(stringResource(R.string.lock)) }
    }
    if (query.isNotBlank()) {
        val matches = searchResult?.takeIf { it.first == query }?.second
        if (searching && matches == null) {
            Text(stringResource(R.string.searching))
        } else {
            LazyColumn {
                items(matches.orEmpty(), key = { "entry:${it.path}" }) { entry ->
                    Text(
                        entry.path,
                        Modifier.fillMaxWidth().clickable { onEntry(entry) }.padding(12.dp),
                    )
                }
            }
        }
    } else {
        val rows = index.children(folder)
        LazyColumn {
            items(rows, key = { "${it.isFolder}:${it.path}" }) { row ->
                val entry = if (row.isFolder) null else index.entry(row.path)
                Row(
                    Modifier.fillMaxWidth().padding(4.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    Text(row.path.substringAfterLast('/'), Modifier.weight(1f).padding(12.dp))
                    if (!row.isFolder) DownloadIndicator(device, row.path, cacheEpoch)
                    if (row.isFolder)
                        TextButton(onClick = { onFolder(row.path) }) {
                            Text(stringResource(R.string.open_folder))
                        }
                    if (!row.isFolder && entry != null)
                        TextButton(onClick = { onEntry(entry) }) {
                            Text(stringResource(R.string.open_entry))
                        }
                }
            }
        }
    }
}

@Composable
private fun DownloadIndicator(device: ReaderDevice, path: String, cacheEpoch: Int) {
    var downloaded by remember(device, path, cacheEpoch) { mutableStateOf<Boolean?>(null) }
    LaunchedEffect(device, path, cacheEpoch) {
        runWork({ device.isDownloaded(path) }) { result -> downloaded = result.getOrDefault(false) }
    }
    Text(
        text =
            stringResource(
                if (downloaded == true) R.string.downloaded_local else R.string.downloaded_cloud
            ),
        modifier = Modifier.padding(12.dp),
    )
}

@Composable
private fun SyncRequiredScreen(busy: Boolean, onReenroll: () -> Unit, onSync: () -> Unit) {
    Text(stringResource(R.string.cache_missing))
    Button(onClick = onSync, enabled = !busy) { Text(stringResource(R.string.sync)) }
    TextButton(onClick = onReenroll, enabled = !busy) {
        Text(stringResource(R.string.new_enrollment))
    }
}

@Composable
private fun StatusScreen(
    device: ReaderDevice,
    locked: Boolean,
    busy: Boolean,
    cacheEpoch: Int,
    retentionMillis: Long,
    onBack: () -> Unit,
    onReenroll: () -> Unit,
    onRetentionChanged: (Long) -> Unit,
    onClear: () -> Unit,
    onMoveManual: (String, ConfirmedHost) -> Unit,
    onMoveCode: (JoinCandidate) -> Unit,
    onError: (Throwable) -> Unit,
) {
    val context = LocalContext.current
    var status by
        remember(device) {
            mutableStateOf<io.github.mtdb.passmesh.core.DeviceStatus?>(null)
        }
    var confirmClear by remember { mutableStateOf(false) }
    var showMove by remember { mutableStateOf(false) }
    var showRetentionMenu by remember { mutableStateOf(false) }
    LaunchedEffect(device, cacheEpoch) {
        runWork({ device.status() }) { result -> status = result.getOrNull() }
    }
    TextButton(onClick = onBack) { Text(stringResource(R.string.back)) }
    Text(stringResource(R.string.status), style = MaterialTheme.typography.titleLarge)
    status?.let {
        Text(stringResource(R.string.status_device_name, it.name))
        Text(stringResource(R.string.status_device_id, it.id))
        Text(stringResource(R.string.status_generation, it.generation))
        Text(
            stringResource(
                R.string.status_sync,
                android.text.format.DateUtils.formatDateTime(
                    context,
                    it.lastSync * 1_000,
                    android.text.format.DateUtils.FORMAT_SHOW_DATE or
                        android.text.format.DateUtils.FORMAT_SHOW_TIME,
                ),
            )
        )
        Text(stringResource(R.string.status_address, it.address))
        Text(stringResource(R.string.status_master, it.master.chunked(4).joinToString(" ")))
        Text(stringResource(if (locked) R.string.status_locked else R.string.status_unlocked))
        Text(stringResource(R.string.status_cache, it.cacheBytes))
    }
    val retentionLabel =
        retentionOptions.firstOrNull { it.first == retentionMillis }?.second
            ?: R.string.retention_five_minutes
    TextButton(onClick = { showRetentionMenu = true }, enabled = !busy) {
        Text(stringResource(R.string.status_retention, stringResource(retentionLabel)))
    }
    DropdownMenu(
        expanded = showRetentionMenu,
        onDismissRequest = { showRetentionMenu = false },
    ) {
        retentionOptions.forEach { (duration, label) ->
            DropdownMenuItem(
                text = { Text(stringResource(label)) },
                onClick = {
                    showRetentionMenu = false
                    onRetentionChanged(duration)
                },
            )
        }
    }
    Button(onClick = { confirmClear = true }, enabled = !busy) {
        Text(stringResource(R.string.clear_cache))
    }
    TextButton(onClick = onReenroll, enabled = !busy) {
        Text(stringResource(R.string.new_enrollment))
    }
    Button(onClick = { showMove = !showMove }, enabled = !busy) {
        Text(stringResource(if (showMove) R.string.cancel else R.string.move_repository))
    }
    if (showMove) RepositoryMoveScreen(busy, onMoveManual, onMoveCode, onError)
    if (confirmClear) {
        AlertDialog(
            onDismissRequest = { confirmClear = false },
            title = { Text(stringResource(R.string.clear_cache)) },
            text = { Text(stringResource(R.string.clear_cache_warning)) },
            confirmButton = {
                TextButton(
                    onClick = {
                        confirmClear = false
                        onClear()
                    }
                ) {
                    Text(stringResource(R.string.clear))
                }
            },
            dismissButton = {
                TextButton(onClick = { confirmClear = false }) {
                    Text(stringResource(R.string.cancel))
                }
            },
        )
    }
}

@Composable
private fun EntryScreen(
    entry: CatalogEntry,
    unlocked: Boolean,
    retentionMillis: Long,
    revealed: Map<String, VerifiedField>,
    busy: Boolean,
    onBack: () -> Unit,
    onUnlock: (ByteArray, SecretAction) -> Unit,
    onReveal: (String) -> Unit,
    onHide: (String) -> Unit,
    onCopy: (String) -> Unit,
    storedText: String?,
    onStored: () -> Unit,
    biometricEnabled: Boolean,
    onBiometricUnlock: (SecretAction, (Boolean) -> Unit) -> Unit,
    onEnableBiometric: (ByteArray) -> Unit,
    onDisableBiometric: () -> Unit,
) {
    var showUnlock by remember { mutableStateOf(false) }
    var pendingAction by remember { mutableStateOf<SecretAction?>(null) }
    var showBiometricSetup by remember { mutableStateOf(false) }
    var nowSeconds by remember { mutableLongStateOf(System.currentTimeMillis() / 1000) }
    var otpDeadlines by remember {
        mutableStateOf<Map<String, Pair<VerifiedField, Long>>>(emptyMap())
    }
    LaunchedEffect(revealed, retentionMillis) {
        val now = System.currentTimeMillis() / 1000
        val deadlines =
            otpDeadlines
                .filter { (field, stored) -> revealed[field] === stored.first }
                .toMutableMap()
        revealed.forEach { (field, value) ->
            if (value.isOtp && deadlines[field]?.first !== value) {
                val secondsLeft = value.display(now)?.secondsLeft ?: 0
                deadlines[field] = value to (now + secondsLeft)
            }
        }
        otpDeadlines = deadlines
        while (revealed.values.any(VerifiedField::isOtp)) {
            val current = System.currentTimeMillis() / 1000
            nowSeconds = current
            if (retentionMillis == 0L) {
                deadlines
                    .filter { (field, stored) ->
                        current >= stored.second && revealed[field] === stored.first
                    }
                    .keys
                    .forEach(onHide)
            }
            kotlinx.coroutines.delay(1000)
        }
    }
    fun requestUnlock(action: SecretAction) {
        pendingAction = action
        showUnlock = true
    }
    TextButton(onClick = onBack) { Text(stringResource(R.string.back)) }
    Text(entry.path, style = MaterialTheme.typography.titleLarge)
    LazyColumn {
        items(entry.fields, key = { it }) { field ->
            Column(Modifier.fillMaxWidth().padding(vertical = 8.dp)) {
                Text(field, style = MaterialTheme.typography.titleMedium)
                revealed[field]?.let { value ->
                    val code = value.display(nowSeconds)
                    Text(
                        when {
                            code != null -> code.code
                            value.isOtp -> stringResource(R.string.invalid_otp)
                            else -> value.text(nowSeconds)
                        }
                    )
                    if (code != null) Text(stringResource(R.string.otp_seconds, code.secondsLeft))
                }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    if (revealed.containsKey(field)) {
                        Row {
                            TextButton(onClick = { onHide(field) }) {
                                Text(stringResource(R.string.hide))
                            }
                            TextButton(
                                onClick = {
                                    if (retentionMillis == 0L || !unlocked) {
                                        requestUnlock(SecretAction.Copy(field))
                                    } else onCopy(field)
                                }
                            ) {
                                Text(stringResource(R.string.copy))
                            }
                        }
                    } else
                        TextButton(
                            onClick = {
                                if (unlocked && retentionMillis > 0) onReveal(field)
                                else requestUnlock(SecretAction.Reveal(field))
                            },
                            enabled = !busy,
                        ) {
                            Text(stringResource(R.string.reveal))
                        }
                }
            }
        }
    }
    Button(
        onClick = {
            if (unlocked && retentionMillis > 0) onStored()
            else requestUnlock(SecretAction.ShowStored)
        },
        enabled = !busy,
    ) {
        Text(stringResource(R.string.show_as_stored))
    }
    if (!biometricEnabled) {
        TextButton(onClick = { showBiometricSetup = true }, enabled = !busy) {
            Text(stringResource(R.string.enable_biometric))
        }
    } else {
        TextButton(onClick = onDisableBiometric, enabled = !busy) {
            Text(stringResource(R.string.disable_biometric))
        }
    }
    storedText?.let { Text(it, style = MaterialTheme.typography.bodySmall) }
    if (showUnlock)
        UnlockDialog(
            action = pendingAction ?: SecretAction.ShowStored,
            biometricEnabled = biometricEnabled,
            busy = busy,
            retentionMillis = retentionMillis,
            onDismiss = {
                showUnlock = false
                pendingAction = null
            },
            onUnlock = { bytes, action ->
                onUnlock(bytes, action)
                showUnlock = false
            },
            onBiometricUnlock = { action, finish ->
                onBiometricUnlock(action) { success ->
                    if (success) {
                        showUnlock = false
                        pendingAction = null
                    }
                    finish(success)
                }
            },
        )
    if (showBiometricSetup) {
        BiometricSetupDialog(
            onDismiss = { showBiometricSetup = false },
            onEnable = {
                onEnableBiometric(it)
                showBiometricSetup = false
            },
        )
    }
}

@Composable
private fun BiometricSetupDialog(onDismiss: () -> Unit, onEnable: (ByteArray) -> Unit) {
    var passphrase by remember { mutableStateOf("") }
    AlertDialog(
        onDismissRequest = {
            passphrase = ""
            onDismiss()
        },
        title = { Text(stringResource(R.string.enable_biometric)) },
        text = {
            OutlinedTextField(
                passphrase,
                { passphrase = it },
                label = { Text(stringResource(R.string.passphrase)) },
                visualTransformation = PasswordVisualTransformation(),
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
            )
        },
        confirmButton = {
            TextButton(
                onClick = {
                    val bytes = passphrase.toByteArray()
                    passphrase = ""
                    onEnable(bytes)
                }
            ) {
                Text(stringResource(R.string.enable_biometric))
            }
        },
        dismissButton = {
            TextButton(
                onClick = {
                    passphrase = ""
                    onDismiss()
                }
            ) {
                Text(stringResource(R.string.cancel))
            }
        },
    )
}

@Composable
private fun UnlockDialog(
    action: SecretAction,
    biometricEnabled: Boolean,
    busy: Boolean,
    retentionMillis: Long,
    onDismiss: () -> Unit,
    onUnlock: (ByteArray, SecretAction) -> Unit,
    onBiometricUnlock: (SecretAction, (Boolean) -> Unit) -> Unit,
) {
    var passphrase by remember { mutableStateOf("") }
    AlertDialog(
        onDismissRequest = {
            passphrase = ""
            onDismiss()
        },
        title = { Text(stringResource(R.string.unlock_title)) },
        text = {
            Column {
                OutlinedTextField(
                    passphrase,
                    { passphrase = it },
                    label = { Text(stringResource(R.string.passphrase)) },
                    visualTransformation = PasswordVisualTransformation(),
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
                )
                if (retentionMillis == 0L) {
                    Text(stringResource(R.string.zero_retention_action))
                }
            }
        },
        confirmButton = {
            Column {
                TextButton(
                    onClick = {
                        val bytes = passphrase.toByteArray()
                        passphrase = ""
                        onUnlock(bytes, action)
                    },
                    enabled = !busy,
                ) {
                    Text(stringResource(R.string.unlock))
                }
                if (biometricEnabled) {
                    TextButton(
                        onClick = { onBiometricUnlock(action, {}) },
                        enabled = !busy,
                    ) {
                        Text(stringResource(R.string.unlock_biometric))
                    }
                }
            }
        },
        dismissButton = {
            TextButton(
                onClick = {
                    passphrase = ""
                    onDismiss()
                }
            ) {
                Text(stringResource(R.string.cancel))
            }
        },
    )
}

private fun copyRequest(context: Context, request: String) {
    val command = "passmesh device add passmesh-request:$request"
    ClipboardExpiry.copy(context, command, sensitive = false)
}

private fun shareRequest(context: Context, request: String) {
    val command = "passmesh device add passmesh-request:$request"
    context.startActivity(
        Intent.createChooser(
            Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, command),
            context.getString(R.string.share_command),
        )
    )
}

@Composable
private fun RepositoryMoveScreen(
    busy: Boolean,
    onMoveManual: (String, ConfirmedHost) -> Unit,
    onMoveCode: (JoinCandidate) -> Unit,
    onError: (Throwable) -> Unit,
) {
    var manual by remember { mutableStateOf(false) }
    var address by remember { mutableStateOf("") }
    var confirmedHost by remember { mutableStateOf<ConfirmedHost?>(null) }
    var joinCode by remember { mutableStateOf("") }
    var candidate by remember { mutableStateOf<JoinCandidate?>(null) }
    var scanning by remember { mutableStateOf(false) }

    TextButton(
        onClick = {
            manual = !manual
            confirmedHost = null
            candidate = null
        }
    ) {
        Text(stringResource(if (manual) R.string.use_join_code else R.string.enter_manually))
    }
    if (manual) {
        OutlinedTextField(
            address,
            {
                address = it
                confirmedHost = null
            },
            label = { Text(stringResource(R.string.repository_address)) },
            modifier = Modifier.fillMaxWidth(),
        )
        Button(
            onClick = {
                val checkedAddress = address
                runWork({ Reader.probeHost(checkedAddress) }) { result ->
                    result
                        .onSuccess { if (address == checkedAddress) confirmedHost = it }
                        .onFailure(onError)
                }
            },
            enabled = address.isNotBlank() && !busy,
        ) {
            Text(stringResource(R.string.check_host))
        }
        confirmedHost?.let { host ->
            Text(stringResource(R.string.host_fingerprint, host.fingerprint))
            Button(onClick = { onMoveManual(address, host) }, enabled = !busy) {
                Text(stringResource(R.string.move_and_sync))
            }
        }
    } else {
        Button(onClick = { scanning = !scanning }) {
            Text(stringResource(if (scanning) R.string.hide_scanner else R.string.scan_code))
        }
        if (scanning)
            QrScanner { scanned ->
                joinCode = scanned
                candidate = null
                scanning = false
            }
        OutlinedTextField(
            joinCode,
            {
                joinCode = it
                candidate = null
            },
            label = { Text(stringResource(R.string.join_code)) },
            modifier = Modifier.fillMaxWidth(),
            minLines = 2,
        )
        Button(
            onClick = {
                val code = joinCode
                runWork({ Reader.readJoinCode(code) }) { result ->
                    result.onSuccess { candidate = it }.onFailure(onError)
                }
            },
            enabled = joinCode.isNotBlank() && !busy,
        ) {
            Text(stringResource(R.string.review_repository))
        }
        candidate?.let { reviewed ->
            Text(stringResource(R.string.repository_preview, reviewed.address))
            Text(
                stringResource(
                    R.string.master_preview,
                    reviewed.master.chunked(4).joinToString(" "),
                )
            )
            Button(onClick = { onMoveCode(reviewed) }, enabled = !busy) {
                Text(stringResource(R.string.confirm_move))
            }
        }
    }
}
