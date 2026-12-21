package io.github.mtdb.passmesh.ui

import android.app.Activity
import android.content.Context
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.security.keystore.KeyPermanentlyInvalidatedException
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.core.content.edit
import io.github.mtdb.passmesh.R
import io.github.mtdb.passmesh.core.ConfirmedHost
import io.github.mtdb.passmesh.core.JoinCandidate
import io.github.mtdb.passmesh.core.PendingProposal
import io.github.mtdb.passmesh.core.Reader
import io.github.mtdb.passmesh.core.ReaderDevice
import io.github.mtdb.passmesh.core.UnlockedKey
import io.github.mtdb.passmesh.core.VerifiedField
import io.github.mtdb.passmesh.keys.BiometricUnlockStore
import io.github.mtdb.passmesh.keys.DeviceFiles
import io.github.mtdb.passmesh.keys.SessionDeadline
import java.io.File
import java.util.concurrent.Executors
import javax.crypto.Cipher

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

/**
 * Runs [block] on the single worker thread, which serializes every call on the device and its keys,
 * then delivers its result to [done] on the main thread.
 */
internal fun <T> runWork(block: () -> T, done: (Result<T>) -> Unit) {
    stateWorker.execute {
        val result = runCatching(block)
        stateMainHandler.post { done(result) }
    }
}

/** Opens the accepted catalog with CK. Runs on the worker thread. */
private fun ReaderDevice.openCatalog(ck: ByteArray): CatalogIndex {
    open(ck)
    return CatalogIndex(catalog())
}

/**
 * The app's state. Its methods run on the main thread and hand native work to [runWork]; results
 * are assigned back on the main thread.
 *
 * [root] and [aliasPrefix] name the device's files and Keystore keys; tests use their own.
 */
@Stable
internal class HomeState(
    context: Context,
    root: File = context.noBackupFilesDir,
    aliasPrefix: String = "passmesh",
) {
    private val context = context.applicationContext
    val files = DeviceFiles(root, "$aliasPrefix.catalog-key")
    val biometricStore =
        BiometricUnlockStore(File(files.directory, "sk.biometric"), "$aliasPrefix.sk-biometric")
    private val preferences = context.getSharedPreferences("settings", Context.MODE_PRIVATE)

    var ready by mutableStateOf(false)
        private set

    var busy by mutableStateOf(true)
        private set

    var message by mutableStateOf<Int?>(null)
        private set

    var lockEpoch by mutableLongStateOf(0)
        private set

    var device by mutableStateOf<ReaderDevice?>(null)
        private set

    var accessGroup by mutableStateOf("")
        private set

    var accessLevel by mutableStateOf("read")
        private set

    var joined by mutableStateOf(false)
        private set

    var request by mutableStateOf<String?>(null)
        private set

    var requestCode by mutableStateOf<String?>(null)
        private set

    var index by mutableStateOf<CatalogIndex?>(null)
        private set

    var pendingProposals by mutableStateOf<List<PendingProposal>>(emptyList())
        private set

    var editorFields by mutableStateOf<List<Pair<String, ByteArray>>?>(null)
        private set

    var retiredDeviceID by mutableStateOf<String?>(null)
        private set

    /**
     * Whether each entry's file for the current catalog is cached, looked up as its row appears and
     * kept until the catalog changes.
     */
    val downloaded = mutableStateMapOf<String, Boolean>()
    private val checkingDownloads = mutableSetOf<String>()

    var retentionMillis by mutableLongStateOf(readRetention())
        private set

    var biometricEnabled by mutableStateOf(false)
        private set

    var unlocked by mutableStateOf<UnlockedKey?>(null)
        private set

    var revealed by mutableStateOf<Map<String, VerifiedField>>(emptyMap())
        private set

    var storedText by mutableStateOf<String?>(null)
        private set

    /** The action waiting for an SK unlock. */
    val unlockFlow = UnlockFlow()

    var showBiometricSetup by mutableStateOf(false)
    var showReenrollConfirmation by mutableStateOf(false)
    val navigation = HomeNavigation(onLeaveEntry = ::lock)
    val session = SessionDeadline { SystemClock.elapsedRealtime() }
    private val operationEpoch = OperationEpoch()
    private var cancelBiometricPrompt: (() -> Unit)? = null

    val route: HomeRoute
        get() = homeRoute(ready, device != null, joined, index != null, navigation)

    fun showError(error: Throwable) {
        message = failureMessage(error)
    }

    /** Starts a user operation; the previous operation's message no longer applies. */
    private fun begin() {
        busy = true
        message = null
    }

    /** Runs [work] on the worker as one user operation, then [onSuccess] on the main thread. */
    private fun <T> operation(work: () -> T, onSuccess: (T) -> Unit) {
        begin()
        runWork(work) { result ->
            busy = false
            result.onSuccess(onSuccess).onFailure(::showError)
        }
    }

    /** Runs [use] with CK, wiped afterwards. Runs on the worker thread. */
    private fun <T> withCatalogKey(use: (ByteArray) -> T): T {
        val ck = files.loadCatalogKey()
        try {
            return use(ck)
        } finally {
            ck.fill(0)
        }
    }

    private fun showCatalog(catalog: CatalogIndex?, refreshPending: Boolean = true) {
        index = catalog
        downloaded.clear()
        checkingDownloads.clear()
        if (catalog != null) navigation.keepWithin(catalog)
        val target = device
        if (catalog != null && target != null) {
            runWork({ target.access() }) {
                it.onSuccess { accessLevel = it }.onFailure(::showError)
            }
            if (refreshPending) {
                runWork({ withCatalogKey(target::pending) }) {
                    it.onSuccess { consumePending(target, it) }.onFailure(::showError)
                }
            }
        } else {
            pendingProposals = emptyList()
        }
    }

    /** Looks up whether [path] is downloaded, once per catalog unless [again]. */
    fun checkDownloaded(path: String, again: Boolean = false) {
        val target = device ?: return
        val catalog = index ?: return
        if (!again && path in downloaded) return
        if (!checkingDownloads.add(path)) return
        runWork({ target.isDownloaded(path) }) { result ->
            if (index !== catalog) return@runWork
            checkingDownloads.remove(path)
            downloaded[path] = result.getOrDefault(false)
        }
    }

    // Enrollment, sync and the repository.

    /** What startup and enrollment read from the device, on the worker thread. */
    private class Startup(
        val device: ReaderDevice,
        val group: String,
        val joined: Boolean,
        val request: String?,
        val requestCode: String?,
        val catalog: Result<CatalogIndex>?,
    )

    private fun readStartup(loaded: ReaderDevice): Startup {
        val status = loaded.status()
        return Startup(
            loaded,
            status.group,
            status.joined,
            if (status.joined) null else runCatching { loaded.request() }.getOrNull(),
            if (status.joined) null else runCatching { loaded.requestCode() }.getOrNull(),
            if (status.joined) runCatching { withCatalogKey { loaded.openCatalog(it) } } else null,
        )
    }

    private fun showStartup(startup: Startup) {
        device = startup.device
        accessGroup = startup.group
        joined = startup.joined
        request = startup.request
        requestCode = startup.requestCode
        startup.catalog?.onSuccess(::showCatalog)?.onFailure(::showError)
    }

    fun initialize() {
        runWork({
            files.recover()
            val hasBiometricCopy = runCatching { biometricStore.hasCopy() }.getOrDefault(false)
            hasBiometricCopy to if (files.exists()) readStartup(files.load()) else null
        }) { result ->
            busy = false
            ready = true
            result
                .onSuccess { (hasBiometricCopy, startup) ->
                    biometricEnabled = hasBiometricCopy
                    startup?.let(::showStartup)
                }
                .onFailure(::showError)
        }
    }

    fun enroll(name: String, group: String, access: String, passphrase: ByteArray) =
        operation(
            {
                try {
                    readStartup(files.enroll(name, group, access, passphrase))
                } finally {
                    passphrase.fill(0)
                }
            },
            ::showStartup,
        )

    fun startNewEnrollment() {
        lock()
        val old = device
        operation({
            val oldDeviceID = old?.status()?.id.orEmpty()
            biometricStore.delete()
            files.delete()
            oldDeviceID
        }) { oldDeviceID ->
            device = null
            accessGroup = ""
            joined = false
            biometricEnabled = false
            request = null
            requestCode = null
            showCatalog(null)
            navigation.reset()
            retiredDeviceID = oldDeviceID
            message = R.string.reenroll_next_steps
        }
    }

    fun probeHost(address: String, onHost: (ConfirmedHost) -> Unit) =
        operation({ Reader.probeHost(address) }, onHost)

    fun readJoinCode(text: String, onCandidate: (JoinCandidate) -> Unit) =
        operation({ Reader.readJoinCode(text) }, onCandidate)

    fun manualJoinCode(
        address: String,
        fingerprint: String,
        host: ConfirmedHost,
        onCandidate: (JoinCandidate) -> Unit,
    ) = operation({ Reader.manualJoinCode(address, fingerprint, host) }, onCandidate)

    /** The device stays joined even if its first catalog cannot be opened yet. */
    fun join(candidate: JoinCandidate) {
        val target =
            device
                ?: run {
                    return
                }
        operation({
            withCatalogKey { ck ->
                target.join(candidate, ck)
                runCatching { target.openCatalog(ck) }
            }
        }) { opened ->
            joined = true
            opened.onSuccess(::showCatalog).onFailure(::showError)
        }
    }

    fun sync() {
        val target = device ?: return
        operation({
            withCatalogKey { ck ->
                target.sync(ck)
                val catalog = target.openCatalog(ck)
                catalog to target.pending(ck)
            }
        }) { (catalog, pending) ->
            showCatalog(catalog, refreshPending = false)
            consumePending(target, pending)
        }
    }

    /** Closes the catalog even if clearing fails part way, because the cache may be incomplete. */
    fun clearCache() {
        val target = device ?: return
        begin()
        runWork({ target.clearCache() }) { result ->
            busy = false
            showCatalog(null)
            navigation.reset()
            result.onFailure(::showError)
        }
    }

    fun moveManual(address: String, host: ConfirmedHost) = move { target ->
        target.setAddress(address, host)
        withCatalogKey { ck ->
            target.sync(ck)
            target.openCatalog(ck)
        }
    }

    fun moveCode(candidate: JoinCandidate) = move { target ->
        withCatalogKey { ck ->
            target.join(candidate, ck)
            target.openCatalog(ck)
        }
    }

    /** A failed move keeps the saved state, which is loaded again. */
    private fun move(change: (ReaderDevice) -> CatalogIndex) {
        val target = device ?: return
        begin()
        runWork({
            val moved = runCatching { change(target) }
            val current =
                if (moved.isSuccess) target else runCatching { files.load() }.getOrDefault(target)
            current to moved
        }) { result ->
            busy = false
            result
                .onSuccess { (current, moved) ->
                    device = current
                    moved
                        .onSuccess {
                            showCatalog(it)
                            navigation.showStatus = false
                        }
                        .onFailure(::showError)
                }
                .onFailure(::showError)
        }
    }

    // Secrets.

    fun lock() {
        lockEpoch++
        clearEditor()
        val oldKey = unlocked
        operationEpoch.invalidate()
        clearUnlock()
        unlocked = null
        session.lock()
        revealed.values.forEach(VerifiedField::forget)
        revealed = emptyMap()
        storedText = null
        if (oldKey != null) stateWorker.execute { oldKey.wipe() }
    }

    /** Runs [action] on the open entry with the unlocked key, or asks to unlock first. */
    fun request(action: SecretAction) {
        if (writerActionBlocked(action)) {
            action.forget()
            message = R.string.writer_access_required
            return
        }
        val key = activeKey(action) ?: return
        if (action is SecretAction.Copy && showRevealedCopy(action)) return
        val target =
            device
                ?: run {
                    action.forget()
                    return
                }
        val path = proposalPath(action)
        val token = operationEpoch.capture()
        begin()
        runWork({ withCatalogKey { ck -> performSecretAction(target, path, key, action, ck) } }) {
            result ->
            busy = false
            checkDownloaded(path, again = true)
            result
                .onSuccess { value ->
                    deliverIfCurrent(
                        operationEpoch,
                        token,
                        { unlocked === key && session.isValid() },
                        value,
                        ::showActionResult,
                        ::forgetActionResult,
                    )
                }
                .onFailure(::showError)
        }
    }

    private fun writerActionBlocked(action: SecretAction): Boolean =
        (action is SecretAction.Propose || action is SecretAction.LoadForEdit) &&
            !writerCanPropose(accessLevel)

    private fun activeKey(action: SecretAction): UnlockedKey? {
        val key = unlocked
        if (key == null || !session.isValid()) {
            if (key != null) lock()
            unlockFlow.start(action, biometricEnabled)
            return null
        }
        return key
    }

    private fun showRevealedCopy(action: SecretAction.Copy): Boolean {
        val value = revealed[action.field] ?: return false
        message = null
        showActionResult(copyValue(value))
        return true
    }

    private fun proposalPath(action: SecretAction): String =
        (action as? SecretAction.Propose)?.path ?: navigation.selected?.path ?: ""

    fun cancelUnlock() = clearUnlock()

    fun createProposal(path: String, values: List<Pair<String, CharArray>>) {
        val json = org.json.JSONArray()
        try {
            values.forEach { (name, value) ->
                json.put(org.json.JSONObject().put("name", name).put("value", String(value)))
            }
        } finally {
            values.forEach { it.second.fill('\u0000') }
        }
        val fields = json.toString().toByteArray(Charsets.UTF_8)
        request(SecretAction.Propose("create", "", path, fields))
    }

    fun updateProposal(
        entry: io.github.mtdb.passmesh.core.CatalogEntry,
        fields: List<Pair<String, SecretChars>>,
    ) {
        val json = org.json.JSONArray()
        fields.forEach { (name, value) ->
            json.put(org.json.JSONObject().put("name", name).put("value", value.display()))
        }
        request(
            SecretAction.Propose(
                "update",
                entry.id,
                entry.path,
                json.toString().toByteArray(Charsets.UTF_8),
            )
        )
    }

    fun clearEditor() {
        editorFields?.forEach { it.second.fill(0) }
        editorFields = null
    }

    private fun clearUnlock() {
        val request = unlockFlow.clear()
        request?.action?.forget()
        val cancel = cancelBiometricPrompt
        cancelBiometricPrompt = null
        cancel?.invoke()
        if (request?.stage == UnlockStage.ACTIVE) busy = false
    }

    fun unlockWithPassphrase(passphrase: ByteArray) {
        val request = unlockFlow.takePassphrase()
        if (request == null) {
            passphrase.fill(0)
            return
        }
        runUnlocked(
            request.action,
            operationEpoch.capture(),
            obtainKey = {
                try {
                    Reader.unlock(files.directory.path, passphrase)
                } finally {
                    passphrase.fill(0)
                }
            },
        )
    }

    /** Lets the user explicitly return to biometrics from the passphrase fallback. */
    fun retryBiometric() {
        unlockFlow.retryBiometric()
    }

    /**
     * Opens the system biometric prompt once for the request [requestId]. The UI calls this from a
     * one-shot effect; a null [activity] or an unavailable prompt falls back to the passphrase.
     */
    fun startBiometricUnlock(requestId: Long, activity: Activity?) {
        val request = unlockFlow.beginBiometric(requestId) ?: return
        if (!biometricEnabled || activity == null) {
            unlockFlow.fallBackToPassphrase(requestId)
            return
        }
        val token = operationEpoch.capture()
        begin()
        runWork({ biometricStore.prepareUnlock() }) { prepared ->
            if (!unlockFlow.isActive(requestId)) return@runWork
            prepared
                .onSuccess { cipher ->
                    val cancel =
                        authenticateBiometric(
                            activity,
                            context.getString(R.string.unlock_title),
                            cipher,
                        ) { outcome ->
                            if (unlockFlow.isActive(requestId)) {
                                cancelBiometricPrompt = null
                                handleBiometricOutcome(requestId, token, outcome)
                            }
                        }
                    if (unlockFlow.isActive(requestId)) cancelBiometricPrompt = cancel
                }
                .onFailure { error ->
                    busy = false
                    biometricFailed(error)
                    unlockFlow.fallBackToPassphrase(requestId)
                }
        }
    }

    private fun handleBiometricOutcome(
        requestId: Long,
        token: Long,
        outcome: BiometricOutcome,
    ) {
        when (outcome) {
            is BiometricOutcome.Authenticated -> {
                val request = unlockFlow.completeBiometric(requestId) ?: return
                runUnlocked(
                    request.action,
                    token,
                    { decryptBiometricCopy(outcome.cipher) },
                )
            }
            BiometricOutcome.UsePassphrase,
            BiometricOutcome.Unavailable -> {
                if (unlockFlow.fallBackToPassphrase(requestId)) busy = false
            }
            BiometricOutcome.Cancelled -> {
                if (unlockFlow.cancelBiometric(requestId)) busy = false
            }
        }
    }

    private fun decryptBiometricCopy(cipher: Cipher): UnlockedKey {
        val serialized = biometricStore.unlockAfterAuthentication(cipher)
        try {
            return Reader.keyFromBytes(serialized)
        } finally {
            serialized.fill(0)
        }
    }

    /**
     * Runs [action] on the open entry with the key from [obtainKey] on the worker. The key is kept
     * for the retention time, or wiped at once when it is `0`.
     */
    private fun runUnlocked(
        action: SecretAction,
        token: Long,
        obtainKey: () -> UnlockedKey,
    ) {
        val target = device
        val path = (action as? SecretAction.Propose)?.path ?: navigation.selected?.path.orEmpty()
        val keep = retentionMillis > 0
        begin()
        runWork({
            val key = obtainKey()
            try {
                checkNotNull(target)
                val result = withCatalogKey { ck ->
                    performSecretAction(target, path, key, action, ck)
                }
                UnlockedAction(key.takeIf { keep }, result).also { if (!keep) key.wipe() }
            } catch (error: Exception) {
                key.wipe()
                throw error
            } finally {
                action.forget()
            }
        }) { outcome ->
            busy = false
            if (action !is SecretAction.Propose) checkDownloaded(path, again = true)
            outcome
                .onSuccess { completed ->
                    deliverIfCurrent(
                        operationEpoch,
                        token,
                        { action is SecretAction.Propose || navigation.selected?.path == path },
                        completed,
                        deliver = {
                            adoptKey(it.key)
                            showActionResult(it.result)
                        },
                        discard = {
                            it.key?.wipe()
                            forgetActionResult(it.result)
                        },
                    )
                }
                .onFailure(::showError)
        }
    }

    /** Keeps a newly unlocked key; a key it replaces is wiped on the worker. */
    private fun adoptKey(key: UnlockedKey?) {
        key ?: return
        val oldKey = unlocked
        if (oldKey != null) stateWorker.execute { oldKey.wipe() }
        unlocked = key
        session.unlock(retentionMillis)
    }

    private fun showActionResult(result: SecretActionResult) {
        when (result) {
            is SecretActionResult.FieldValue -> {
                revealed[result.field]?.forget()
                revealed = revealed + (result.field to result.value)
            }
            is SecretActionResult.CopyValue ->
                if (result.invalidOtp) message = R.string.invalid_otp
                else ClipboardExpiry.copy(context, result.value, sensitive = true)
            is SecretActionResult.StoredValue -> {
                storedText = result.bytes.toString(Charsets.UTF_8)
                result.bytes.fill(0)
            }
            SecretActionResult.ProposalSent -> {
                clearEditor()
                message = R.string.proposal_waiting
                refreshPending()
            }
            is SecretActionResult.EditFields -> {
                clearEditor()
                editorFields = result.fields
            }
        }
    }

    private fun refreshPending() {
        val target = device ?: return
        runWork({ withCatalogKey(target::pending) }) { result ->
            result.onSuccess { consumePending(target, it) }.onFailure(::showError)
        }
    }

    private fun consumePending(target: ReaderDevice, pending: List<PendingProposal>) {
        val resolved = pending.filter { it.status != "pending" }
        pendingProposals = pending.filter { it.status == "pending" }
        if (resolved.any(::proposalNotApplied)) message = R.string.proposal_not_applied
        if (resolved.isNotEmpty()) {
            runWork({ target.resolvePending(resolved.map { it.id }) }) { result ->
                result.onFailure(::showError)
            }
        }
    }

    fun hide(field: String) {
        revealed[field]?.forget()
        revealed = revealed - field
    }

    fun hideAll() = revealed.keys.toList().forEach(::hide)

    fun hideStored() {
        storedText = null
    }

    fun copyStoredText() {
        storedText?.let { ClipboardExpiry.copy(context, it, sensitive = true) }
    }

    /** Entry names are private like values, so the path is sensitive and cleared after 30 s. */
    fun copyEntryPath() {
        navigation.selected?.let { ClipboardExpiry.copy(context, it.path, sensitive = true) }
    }

    // Biometric unlock.

    /** An invalidated key cannot be used again: delete the copy and fall back to the passphrase. */
    private fun biometricFailed(error: Throwable) {
        if (
            generateSequence(error) { it.cause }.none { it is KeyPermanentlyInvalidatedException }
        ) {
            showError(error)
            return
        }
        biometricEnabled = false
        message = R.string.biometric_invalidated
        runWork({ biometricStore.delete() }) {}
    }

    fun enableBiometric(activity: Activity, passphrase: ByteArray) {
        showBiometricSetup = false
        begin()
        runWork({ prepareBiometricSetup(passphrase) }) { prepared ->
            prepared
                .onSuccess { (cipher, serialized) ->
                    authenticateBiometric(
                        activity,
                        context.getString(R.string.enable_biometric),
                        cipher,
                    ) { outcome ->
                        if (outcome is BiometricOutcome.Authenticated) {
                            saveBiometricCopy(outcome.cipher, serialized)
                        } else {
                            serialized.fill(0)
                            abandonBiometricSetup(null)
                        }
                    }
                }
                .onFailure(::abandonBiometricSetup)
        }
    }

    private fun prepareBiometricSetup(passphrase: ByteArray): Pair<Cipher, ByteArray> {
        val serialized =
            try {
                val key = Reader.unlock(files.directory.path, passphrase)
                try {
                    key.serialize()
                } finally {
                    key.wipe()
                }
            } finally {
                passphrase.fill(0)
            }
        return try {
            biometricStore.prepareSetup() to serialized
        } catch (error: Exception) {
            serialized.fill(0)
            throw error
        }
    }

    private fun saveBiometricCopy(cipher: Cipher, serialized: ByteArray) {
        runWork({
            try {
                biometricStore.saveAfterAuthentication(cipher, serialized)
            } finally {
                serialized.fill(0)
            }
        }) { saved ->
            saved
                .onSuccess {
                    busy = false
                    biometricEnabled = true
                }
                .onFailure(::abandonBiometricSetup)
        }
    }

    /** Deletes a half-made biometric copy. [error] is shown unless the user cancelled. */
    private fun abandonBiometricSetup(error: Throwable?) {
        runWork({ biometricStore.delete() }) {
            busy = false
            error?.let(::showError)
        }
    }

    fun disableBiometric() = operation({ biometricStore.delete() }) { biometricEnabled = false }

    fun changeRetention(timeoutMillis: Long) {
        if (timeoutMillis < retentionMillis) {
            session.tighten(timeoutMillis)
            if (unlocked != null && !session.isValid()) lock()
        }
        retentionMillis = timeoutMillis
        preferences.edit { putLong(RETENTION_PREFERENCE, timeoutMillis) }
    }

    private fun readRetention(): Long {
        val stored = preferences.getLong(RETENTION_PREFERENCE, DEFAULT_RETENTION_MILLIS)
        return stored.takeIf { candidate -> retentionOptions.any { it.first == candidate } }
            ?: DEFAULT_RETENTION_MILLIS
    }
}
