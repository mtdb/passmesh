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
import io.github.mtdb.passmesh.core.CatalogEntry
import io.github.mtdb.passmesh.core.ConfirmedHost
import io.github.mtdb.passmesh.core.JoinCandidate
import io.github.mtdb.passmesh.core.PendingChange
import io.github.mtdb.passmesh.core.PendingState
import io.github.mtdb.passmesh.core.ProposedChange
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

/** The accepted catalog and this phone's pending changes. */
private class VaultView(val index: CatalogIndex, val pending: List<PendingChange>)

/** Opens the accepted catalog with CK. Runs on the worker thread. */
private fun ReaderDevice.openVault(ck: ByteArray): VaultView {
    open(ck)
    val pending = pending(ck)
    return VaultView(CatalogIndex(catalog(), pending), pending)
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

    /** This phone's own changes that are not applied. They stay when the catalog is closed. */
    var pendingChanges by mutableStateOf<List<PendingChange>>(emptyList())
        private set

    /** The entry being created or edited, or null when the editor is closed. */
    var editor by mutableStateOf<EntryDraft?>(null)
        private set

    var retiredDeviceID by mutableStateOf<String?>(null)
        private set

    /**
     * Whether each entry's file for the current catalog is cached, looked up as its row appears and
     * kept until the catalog changes.
     */
    val downloaded = mutableStateMapOf<String, Boolean>()
    private val checkingDownloads = mutableSetOf<String>()

    /** Changes with the catalog, so that a late download check cannot describe another one. */
    private var catalogEpoch = 0L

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

    private fun showVault(view: VaultView) {
        pendingChanges = view.pending
        replaceIndex(view.index)
        navigation.keepWithin(view.index)
        readAccess()
    }

    private fun closeVault() = replaceIndex(null)

    private fun replaceIndex(catalog: CatalogIndex?) {
        index = catalog
        catalogEpoch++
        downloaded.clear()
        checkingDownloads.clear()
    }

    private fun readAccess() {
        val target = device ?: return
        runWork({ target.access() }) { it.onSuccess { accessLevel = it }.onFailure(::showError) }
    }

    /**
     * Shows what a submission or another action on a pending change left. It may have accepted a
     * newer catalog, even if it failed. An open editor stays, and an open entry moves to the
     * version that is now shown by default.
     */
    private fun refreshVault() {
        val target = device ?: return
        runWork({ withCatalogKey(target::openVault) }) { result ->
            result
                .onSuccess { view ->
                    pendingChanges = view.pending
                    if (index?.approved == view.index.approved) index = view.index
                    else replaceIndex(view.index)
                    readAccess()
                    if (editor == null) refreshSelection(view.index)
                }
                .onFailure(::showError)
        }
    }

    private fun refreshSelection(catalog: CatalogIndex) {
        val selected = navigation.selected ?: return
        val entry = catalog.defaultEntry(selected.id)
        if (entry == null) navigation.closeEntry() else showVersion(entry)
    }

    /** Shows another version of the open entry; values of the previous one are hidden. */
    fun showVersion(entry: CatalogEntry) {
        if (navigation.selected == entry) return
        hideAll()
        hideStored()
        navigation.selected = entry
    }

    /** Looks up whether [path] is downloaded, once per catalog unless [again]. */
    fun checkDownloaded(path: String, again: Boolean = false) {
        val target = device ?: return
        if (index == null) return
        val epoch = catalogEpoch
        if (!again && path in downloaded) return
        if (!checkingDownloads.add(path)) return
        runWork({ target.isDownloaded(path) }) { result ->
            if (catalogEpoch != epoch) return@runWork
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
        val vault: Result<VaultView>?,
        val pending: Result<List<PendingChange>>,
    )

    private fun readStartup(loaded: ReaderDevice): Startup {
        val status = loaded.status()
        val vault = if (status.joined) runCatching { withCatalogKey(loaded::openVault) } else null
        return Startup(
            loaded,
            status.group,
            status.joined,
            if (status.joined) null else runCatching { loaded.request() }.getOrNull(),
            if (status.joined) null else runCatching { loaded.requestCode() }.getOrNull(),
            vault,
            runCatching { vault?.getOrNull()?.pending ?: withCatalogKey(loaded::pending) },
        )
    }

    private fun showStartup(startup: Startup) {
        device = startup.device
        accessGroup = startup.group
        joined = startup.joined
        request = startup.request
        requestCode = startup.requestCode
        startup.pending.onSuccess { pendingChanges = it }
        startup.vault?.onSuccess(::showVault)?.onFailure(::showError)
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
            closeVault()
            pendingChanges = emptyList()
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
                runCatching { target.openVault(ck) }
            }
        }) { opened ->
            joined = true
            opened.onSuccess(::showVault).onFailure(::showError)
        }
    }

    fun sync() {
        val target = device ?: return
        operation(
            {
                withCatalogKey { ck ->
                    target.sync(ck)
                    target.openVault(ck)
                }
            },
            ::showVault,
        )
    }

    // Pending changes.

    /** Sends an unconfirmed change again; the result is the state the refreshed list shows. */
    fun resend(change: PendingChange) = changePending { target, ck -> target.resend(change.id, ck) }

    fun discard(change: PendingChange) = changePending { target, ck ->
        target.discard(change.id, ck)
    }

    private fun changePending(work: (ReaderDevice, ByteArray) -> Unit) {
        val target = device ?: return
        begin()
        runWork({ withCatalogKey { ck -> work(target, ck) } }) { result ->
            busy = false
            result.onFailure(::showError)
            refreshVault()
        }
    }

    /** Opens the text of a change that was not applied, to send it again. */
    fun editAgain(change: PendingChange) = request(SecretAction.LoadForEdit(localEntry(change)))

    fun delete(entry: CatalogEntry) =
        request(
            SecretAction.Propose(
                ProposedChange("delete", entryId = entry.id, base = entry.sha256),
                ByteArray(0),
            )
        )

    /** Closes the catalog even if clearing fails part way, because the cache may be incomplete. */
    fun clearCache() {
        val target = device ?: return
        begin()
        runWork({ target.clearCache() }) { result ->
            busy = false
            closeVault()
            navigation.reset()
            result.onFailure(::showError)
        }
    }

    fun moveManual(address: String, host: ConfirmedHost) = move { target ->
        target.setAddress(address, host)
        withCatalogKey { ck ->
            target.sync(ck)
            target.openVault(ck)
        }
    }

    fun moveCode(candidate: JoinCandidate) = move { target ->
        withCatalogKey { ck ->
            target.join(candidate, ck)
            target.openVault(ck)
        }
    }

    /** A failed move keeps the saved state, which is loaded again. */
    private fun move(change: (ReaderDevice) -> VaultView) {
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
                            showVault(it)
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
        val entry = navigation.selected
        val token = operationEpoch.capture()
        begin()
        runWork({ withCatalogKey { ck -> performSecretAction(target, entry, key, action, ck) } }) {
            result ->
            busy = false
            afterAction(action, entry)
            result
                .onSuccess { value ->
                    deliverIfCurrent(
                        operationEpoch,
                        token,
                        {
                            unlocked === key && session.isValid() && stillCurrent(action, entry)
                        },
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

    /** A value belongs to the version it was read from, so another open version discards it. */
    private fun stillCurrent(action: SecretAction, entry: CatalogEntry?): Boolean =
        action is SecretAction.Propose || navigation.selected == entry

    private fun afterAction(action: SecretAction, entry: CatalogEntry?) {
        if (action is SecretAction.Propose) refreshVault()
        else if (entry != null && entry.localChange == null) {
            checkDownloaded(entry.path, again = true)
        }
    }

    fun cancelUnlock() = clearUnlock()

    /** Opens the editor for a new entry in the current folder. */
    fun startCreate() {
        if (!writerCanPropose(accessLevel)) {
            message = R.string.writer_access_required
            return
        }
        message = null
        editor = EntryDraft(null, initialCreatePath(navigation.currentFolder), "")
    }

    /**
     * Sends the editor's text as a create or update proposal; the editor closes once it is sent.
     */
    fun saveEditor(path: String, text: String) {
        val draft = editor ?: return
        val entry = draft.entry
        val bytes = text.toByteArray(Charsets.UTF_8)
        request(
            SecretAction.Propose(
                if (entry == null) {
                    ProposedChange("create", path = path, replaces = draft.replaces)
                } else {
                    ProposedChange(
                        "update",
                        entryId = entry.id,
                        base = entry.sha256,
                        replaces = draft.replaces,
                    )
                },
                bytes,
            )
        )
    }

    fun clearEditor() {
        editor = null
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
        val entry = navigation.selected
        val keep = retentionMillis > 0
        begin()
        runWork({
            val key = obtainKey()
            try {
                checkNotNull(target)
                val result = withCatalogKey { ck ->
                    performSecretAction(target, entry, key, action, ck)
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
            afterAction(action, entry)
            outcome
                .onSuccess { completed ->
                    deliverIfCurrent(
                        operationEpoch,
                        token,
                        { stillCurrent(action, entry) },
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
            is SecretActionResult.ProposalSent -> {
                clearEditor()
                message =
                    if (result.state == PendingState.WAITING) R.string.proposal_waiting
                    else R.string.proposal_not_confirmed
            }
            is SecretActionResult.EditText -> {
                val text = result.bytes.decodeToString()
                result.bytes.fill(0)
                val entry = result.entry
                editor =
                    if (entry.localChange == null) EntryDraft(entry, entry.path, text)
                    else draftAgain(entry, index?.approvedEntry(entry.id), text)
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
