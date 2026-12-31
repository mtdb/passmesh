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
import io.github.mtdb.passmesh.autofill.EntryLink
import io.github.mtdb.passmesh.autofill.LinkStore
import io.github.mtdb.passmesh.autofill.LoginField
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

/** The accepted catalog, this phone's pending changes and its autofill links. */
private class VaultView(
    val index: CatalogIndex,
    val pending: List<PendingChange>,
    val access: String,
    val links: List<EntryLink>,
)

/**
 * The app's state. Its methods run on the main thread and hand native work to [runWork]; results
 * are assigned back on the main thread.
 *
 * [root] and [aliasPrefix] name the device's files and Keystore keys, and [now] is a clock that
 * also counts sleep; tests use their own.
 */
@Stable
internal class HomeState(
    context: Context,
    root: File = context.noBackupFilesDir,
    aliasPrefix: String = "passmesh",
    now: () -> Long = SystemClock::elapsedRealtime,
) {
    private val context = context.applicationContext
    val files = DeviceFiles(root, "$aliasPrefix.catalog-key")
    val biometricStore =
        BiometricUnlockStore(File(files.directory, "sk.biometric"), "$aliasPrefix.sk-biometric")
    private val linkStore = LinkStore(File(files.directory, "links.enc"), "$aliasPrefix.links")
    private val preferences = context.getSharedPreferences("settings", Context.MODE_PRIVATE)

    var ready by mutableStateOf(false)
        private set

    var busy by mutableStateOf(true)
        private set

    var message by mutableStateOf<Int?>(null)
        private set

    var device by mutableStateOf<ReaderDevice?>(null)
        private set

    var accessGroup by mutableStateOf("")
        private set

    var accessLevel by mutableStateOf("read")
        private set

    /** The device's files are there, but cannot be loaded; only a new enrollment can follow. */
    var deviceDamaged by mutableStateOf(false)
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

    /** The entries that may be filled in other apps, and where. */
    var links by mutableStateOf<List<EntryLink>>(emptyList())
        private set

    /** What a [SecretAction.Fill] read, until the fill screen hands it to Android. */
    var fillValues by mutableStateOf<Map<LoginField, String>?>(null)
        private set

    /** The entry being created or edited, or null when the editor is closed. */
    var editor by mutableStateOf<EntryDraft?>(null)
        private set

    var editorHidden by mutableStateOf(false)
        private set

    private val editorDeadline = EditorDeadline(now)
    private val expireEditor = Runnable { expireBackgroundEditor() }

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
    val session = SessionDeadline(now)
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

    /**
     * Opens the accepted catalog with CK. Runs on the worker thread. Links that cannot be read fill
     * nothing, but do not keep the vault closed.
     */
    private fun openVault(target: ReaderDevice, ck: ByteArray): VaultView {
        target.open(ck)
        val pending = target.pending(ck)
        val index = CatalogIndex(target.catalog(), pending)
        val links = runCatching { linkStore.removeStale(index.allEntries) }
        return VaultView(index, pending, target.access(), links.getOrDefault(emptyList()))
    }

    private fun showVault(view: VaultView) {
        links = view.links
        pendingChanges = view.pending
        accessLevel = view.access
        replaceIndex(view.index)
        navigation.keepWithin(view.index)
    }

    private fun closeVault() = replaceIndex(null)

    private fun replaceIndex(catalog: CatalogIndex?) {
        index = catalog
        catalogEpoch++
        downloaded.clear()
        checkingDownloads.clear()
    }

    /**
     * Shows what a submission or another action on a pending change left. It may have accepted a
     * newer catalog, even if it failed. An open editor stays, and an open entry moves to the
     * version that is now shown by default.
     */
    private fun refreshVault() {
        val target = device ?: return
        runWork({ withCatalogKey { ck -> openVault(target, ck) } }) { result ->
            result
                .onSuccess { view ->
                    links = view.links
                    pendingChanges = view.pending
                    accessLevel = view.access
                    if (index?.approved == view.index.approved) index = view.index
                    else replaceIndex(view.index)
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
        val vault =
            if (status.joined) runCatching { withCatalogKey { ck -> openVault(loaded, ck) } }
            else null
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
                .onFailure {
                    deviceDamaged = files.exists()
                    showError(it)
                }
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
            linkStore.delete()
            files.delete()
            oldDeviceID
        }) { oldDeviceID ->
            device = null
            deviceDamaged = false
            accessGroup = ""
            joined = false
            biometricEnabled = false
            request = null
            requestCode = null
            closeVault()
            pendingChanges = emptyList()
            links = emptyList()
            navigation.reset()
            retiredDeviceID = oldDeviceID
            message = R.string.reenroll_next_steps.takeIf { oldDeviceID.isNotEmpty() }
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
                runCatching { openVault(target, ck) }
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
                    openVault(target, ck)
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

    /** Moves to an address whose host key the user confirmed, with the pinned master. */
    fun moveManual(host: ConfirmedHost) = move { target ->
        Reader.manualJoinCode(host.address, target.status().master, host)
    }

    fun moveCode(candidate: JoinCandidate) = move { candidate }

    /** The device keeps its address and catalog unless the new repository passes every check. */
    private fun move(candidate: (ReaderDevice) -> JoinCandidate) {
        val target = device ?: return
        operation({
            withCatalogKey { ck ->
                target.join(candidate(target), ck)
                openVault(target, ck)
            }
        }) { view ->
            showVault(view)
            navigation.settings = null
        }
    }

    // Autofill links.

    /** Reads the links again, because the fill screen may have added one. */
    fun refreshLinks() = runWork({ linkStore.load() }) { result -> result.onSuccess { links = it } }

    fun link(link: EntryLink) = operation({ linkStore.add(link) }) { links = it }

    fun unlink(link: EntryLink) = operation({ linkStore.remove(link) }) { links = it }

    /** Whether [link] is still stored. Runs on the worker thread. */
    fun isLinked(link: (EntryLink) -> Boolean): Boolean = linkStore.load().any(link)

    // Secrets.

    fun lock() = lockSession(keepEditor = false)

    /** Lock secrets immediately but retain an idle editor briefly when the app is backgrounded. */
    fun background() {
        val keepEditor = editor != null && !busy
        lockSession(keepEditor)
        if (keepEditor) {
            editorHidden = true
            editorDeadline.start()
            stateMainHandler.postDelayed(expireEditor, editorDeadline.remainingMillis())
        }
    }

    fun foreground() {
        if (!editorHidden) return
        if (editorDeadline.remainingMillis() == 0L) expireBackgroundEditor()
        else {
            stateMainHandler.removeCallbacks(expireEditor)
            editorDeadline.clear()
            editorHidden = false
        }
    }

    private fun expireBackgroundEditor() {
        if (!editorHidden) return
        val remaining = editorDeadline.remainingMillis()
        if (remaining > 0L) {
            stateMainHandler.postDelayed(expireEditor, remaining)
            return
        }
        clearEditor()
        message = R.string.editor_expired
    }

    private fun lockSession(keepEditor: Boolean) {
        if (!keepEditor) clearEditor()
        showBiometricSetup = false
        val oldKey = unlocked
        operationEpoch.invalidate()
        clearUnlock()
        unlocked = null
        session.lock()
        revealed.values.forEach(VerifiedField::forget)
        revealed = emptyMap()
        storedText = null
        fillValues = null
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
        perform(action, operationEpoch.capture(), newKey = false) { key }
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
        stateMainHandler.removeCallbacks(expireEditor)
        editorDeadline.clear()
        editorHidden = false
        editor = null
    }

    private fun clearUnlock() {
        val request = unlockFlow.clear()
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
        perform(request.action, operationEpoch.capture(), newKey = true) {
            try {
                Reader.unlock(files.directory.path, passphrase)
            } finally {
                passphrase.fill(0)
            }
        }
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
                perform(request.action, token, newKey = true) {
                    decryptBiometricCopy(outcome.cipher)
                }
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
     * Runs [action] on the open entry with the key from [obtainKey] on the worker, and discards its
     * result if the session ended meanwhile. A [newKey] is kept for the retention time, or wiped at
     * once when it is `0` or for a fill, which always asks for its own unlock.
     */
    private fun perform(
        action: SecretAction,
        token: Long,
        newKey: Boolean,
        obtainKey: () -> UnlockedKey,
    ) {
        val target = device
        val entry = navigation.selected
        val keep = newKey && retentionMillis > 0 && action !is SecretAction.Fill
        begin()
        runWork({
            try {
                val key = obtainKey()
                var wipe = newKey
                try {
                    val result = withCatalogKey { ck ->
                        performSecretAction(checkNotNull(target), entry, key, action, ck)
                    }
                    if (keep) wipe = false
                    UnlockedAction(key.takeIf { keep }, result)
                } finally {
                    if (wipe) key.wipe()
                }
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
                        { stillCurrent(action, entry) && (newKey || session.isValid()) },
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
            is SecretActionResult.FillValues ->
                when {
                    result.values == null -> message = R.string.fill_not_linked
                    result.values.isEmpty() -> message = R.string.fill_no_fields
                    else -> fillValues = result.values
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

    /** A lock cancels the setup and wipes the serialized SK. */
    fun enableBiometric(activity: Activity, passphrase: ByteArray) {
        showBiometricSetup = false
        val token = operationEpoch.capture()
        begin()
        runWork({ prepareBiometricSetup(passphrase) }) { prepared ->
            prepared
                .onSuccess { (cipher, serialized) ->
                    val onOutcome = { outcome: BiometricOutcome ->
                        cancelBiometricPrompt = null
                        if (outcome is BiometricOutcome.Authenticated) {
                            saveBiometricCopy(outcome.cipher, serialized)
                        } else {
                            serialized.fill(0)
                            abandonBiometricSetup(null)
                        }
                    }
                    if (!operationEpoch.isCurrent(token)) {
                        onOutcome(BiometricOutcome.Cancelled)
                        return@runWork
                    }
                    cancelBiometricPrompt =
                        authenticateBiometric(
                            activity,
                            context.getString(R.string.enable_biometric),
                            cipher,
                            onOutcome,
                        )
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
