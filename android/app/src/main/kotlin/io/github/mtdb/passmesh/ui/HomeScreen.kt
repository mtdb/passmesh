package io.github.mtdb.passmesh.ui

import android.content.Context
import android.content.Intent
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Tab
import androidx.compose.material3.TabRow
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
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
import io.github.mtdb.passmesh.R
import io.github.mtdb.passmesh.core.ConfirmedHost
import io.github.mtdb.passmesh.core.JoinCandidate
import io.github.mtdb.passmesh.core.Reader
import io.github.mtdb.passmesh.core.ReaderDevice
import io.github.mtdb.passmesh.core.VerifiedField
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

@Composable
fun HomeScreen() {
    val context = LocalContext.current
    val home = remember { HomeState(context) }
    val unlockTitle = stringResource(R.string.unlock_title)
    val enableBiometricTitle = stringResource(R.string.enable_biometric)
    val busyDescription = stringResource(R.string.operation_in_progress)
    val enrollmentScroll = rememberScrollState()

    DisposableEffect(home) {
        onDispose(home::dispose)
    }

    LaunchedEffect(home) { home.initialize() }

    LaunchedEffect(home.unlocked) {
        while (home.unlocked != null) {
            if (!home.session.isValid()) {
                home.lock()
                break
            }
            kotlinx.coroutines.delay(250)
        }
    }

    Scaffold { padding ->
        Column(
            Modifier.fillMaxSize()
                .padding(padding)
                .then(
                    if (home.device != null && home.index == null && !home.joined) {
                        Modifier.verticalScroll(enrollmentScroll)
                    } else {
                        Modifier
                    }
                )
                .padding(20.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text(stringResource(R.string.app_name), style = MaterialTheme.typography.headlineMedium)
            HomeMessage(home)
            HomeRoute(home, context, busyDescription, unlockTitle, enableBiometricTitle)
            ReenrollDialog(home)
        }
    }
}

@Composable
private fun HomeMessage(home: HomeState) {
    val message = home.message ?: return
    Text(
        if (message == R.string.reenroll_next_steps) {
            stringResource(message, home.retiredDeviceID.orEmpty())
        } else {
            stringResource(message)
        },
        color = MaterialTheme.colorScheme.error,
        modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
    )
    if (message == R.string.error_revoked && home.device != null) {
        TextButton(onClick = { home.showReenrollConfirmation = true }, enabled = !home.busy) {
            Text(stringResource(R.string.new_enrollment))
        }
    }
}

@Composable
private fun HomeRoute(
    home: HomeState,
    context: Context,
    busyDescription: String,
    unlockTitle: String,
    enableBiometricTitle: String,
) {
    when {
        home.busy -> BusyIndicator(busyDescription)
        home.device == null -> EnrollmentForm(onEnroll = home::enroll)
        home.index == null && !home.joined -> PendingRoute(home, context)
        home.index == null ->
            SyncRequiredScreen(
                busy = home.busy,
                onReenroll = { home.showReenrollConfirmation = true },
                onSync = home::sync,
            )
        else -> CatalogRoutes(home, unlockTitle, enableBiometricTitle)
    }
}

// Composed before the screens, so their own back handlers, such as closing a scanner, run first.
@Composable
private fun CatalogRoutes(home: HomeState, unlockTitle: String, enableBiometricTitle: String) {
    val navigation = home.navigation
    BackHandler(enabled = navigation.canGoBack, onBack = navigation::back)
    when {
        navigation.showStatus -> StatusRoute(home)
        navigation.selected == null -> CatalogRoute(home)
        else -> EntryRoute(home, unlockTitle, enableBiometricTitle)
    }
}

@Composable
private fun BusyIndicator(description: String) {
    CircularProgressIndicator(Modifier.semantics { contentDescription = description })
}

@Composable
private fun PendingRoute(home: HomeState, context: Context) {
    PendingScreen(
        request = home.request.orEmpty(),
        requestCode = home.requestCode.orEmpty(),
        onCopy = { copyRequest(context, home.request.orEmpty()) },
        onShare = { shareRequest(context, home.request.orEmpty()) },
        busy = home.busy,
        onJoin = home::join,
        onError = home::showError,
    )
}

@Composable
private fun StatusRoute(home: HomeState) {
    val target = home.device ?: return
    StatusScreen(
        device = target,
        locked = home.unlocked == null,
        busy = home.busy,
        cacheEpoch = home.cacheEpoch,
        retentionMillis = home.retentionMillis,
        onBack = { home.navigation.showStatus = false },
        onReenroll = { home.showReenrollConfirmation = true },
        onRetentionChanged = home::changeRetention,
        onMoveManual = home::moveManual,
        onMoveCode = home::moveCode,
        onError = home::showError,
        onClear = home::clearCache,
    )
}

@Composable
private fun CatalogRoute(home: HomeState) {
    val index = home.index ?: return
    val device = home.device ?: return
    val navigation = home.navigation
    CatalogScreen(
        index = index,
        folder = navigation.currentFolder,
        query = navigation.query,
        onQuery = { navigation.query = it },
        onFolder = { navigation.currentFolder = it },
        onUp = navigation::up,
        onEntry = { navigation.selected = it },
        onLock = home::lock,
        busy = home.busy,
        device = device,
        accessGroup = device.status().group,
        cacheEpoch = home.cacheEpoch,
        onStatus = { navigation.showStatus = true },
        onSync = home::sync,
    )
}

@Composable
private fun EntryRoute(home: HomeState, unlockTitle: String, enableBiometricTitle: String) {
    val entry = home.navigation.selected ?: return
    EntryScreen(
        entry = entry,
        unlocked = home.unlocked != null,
        retentionMillis = home.retentionMillis,
        revealed = home.revealed,
        busy = home.busy,
        onBack = home.navigation::closeEntry,
        onUnlock = { passphrase, action -> home.passphraseAction(entry.path, passphrase, action) },
        onReveal = { field -> home.reveal(field, entry.path) },
        onHide = { field -> home.hide(field) },
        onCopy = home::copy,
        storedText = home.storedText,
        onStored = home::showStored,
        biometricEnabled = home.biometricEnabled,
        onBiometricUnlock = { action, finish ->
            home.biometricUnlock(entry.path, action, unlockTitle, finish)
        },
        onEnableBiometric = { passphrase ->
            home.enableBiometric(passphrase, enableBiometricTitle)
        },
        onDisableBiometric = home::disableBiometric,
    )
}

@Composable
private fun ReenrollDialog(home: HomeState) {
    if (!home.showReenrollConfirmation) return
    AlertDialog(
        onDismissRequest = { home.showReenrollConfirmation = false },
        title = { Text(stringResource(R.string.new_enrollment)) },
        text = { Text(stringResource(R.string.reenroll_warning)) },
        confirmButton = {
            TextButton(
                onClick = {
                    home.showReenrollConfirmation = false
                    home.startNewEnrollment()
                }
            ) {
                Text(stringResource(R.string.new_enrollment))
            }
        },
        dismissButton = {
            TextButton(onClick = { home.showReenrollConfirmation = false }) {
                Text(stringResource(R.string.cancel))
            }
        },
    )
}

@Composable
private fun EnrollmentForm(onEnroll: (String, String, ByteArray) -> Unit) {
    val model = android.os.Build.MODEL.orEmpty()
    val defaultName = if (model.isBlank()) stringResource(R.string.default_device_name) else model
    var name by remember(defaultName) { mutableStateOf(defaultName) }
    var group by
        remember(defaultName) {
            mutableStateOf("device-${java.util.UUID.randomUUID().toString().take(8)}")
        }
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
        group,
        { group = it },
        label = { Text(stringResource(R.string.access_group)) },
        supportingText = { Text(stringResource(R.string.access_group_help)) },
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
                onEnroll(name.ifBlank { defaultName }, group, bytes)
            }
        },
        enabled = group.isNotBlank() && passphrase.isNotEmpty() && passphrase == confirmation,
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
    var confirmedHost by remember { mutableStateOf<ConfirmedHost?>(null) }
    var candidate by remember { mutableStateOf<io.github.mtdb.passmesh.core.JoinCandidate?>(null) }
    var scanning by remember { mutableStateOf(false) }
    var showFullRequest by remember { mutableStateOf(false) }
    candidate?.let {
        CandidateReviewScreen(
            candidate = it,
            busy = busy,
            onBack = { candidate = null },
            onJoin = onJoin,
        )
        return
    }
    EnrollmentRequestSteps(
        request = request,
        requestCode = requestCode,
        showFullRequest = showFullRequest,
        onCopy = onCopy,
        onShare = onShare,
        onToggleRequest = { showFullRequest = !showFullRequest },
    )
    Text(stringResource(R.string.join_vault_step), style = MaterialTheme.typography.titleMedium)
    Text(stringResource(R.string.join_vault_instructions))
    JoinMethodTabs(
        manual = manual,
        onJoinCode = {
            manual = false
            confirmedHost = null
            hostFingerprint = null
            candidate = null
        },
        onManual = {
            manual = true
            scanning = false
            confirmedHost = null
            hostFingerprint = null
            candidate = null
        },
    )
    if (manual) {
        ManualJoinForm(
            address = address,
            onAddress = {
                address = it
                confirmedHost = null
                hostFingerprint = null
                candidate = null
            },
            masterFingerprint = masterFingerprint,
            onMasterFingerprint = {
                masterFingerprint = it
                candidate = null
            },
            hostFingerprint = hostFingerprint,
            confirmedHost = confirmedHost,
            busy = busy,
            onHostConfirmed = { host ->
                confirmedHost = host
                hostFingerprint = host.fingerprint
            },
            onCandidate = { candidate = it },
            onError = onError,
        )
    } else {
        JoinCodeForm(
            code = joinCode,
            onCode = {
                joinCode = it
                candidate = null
            },
            scanning = scanning,
            onScanning = { scanning = it },
            busy = busy,
            onCandidate = { candidate = it },
            onError = onError,
        )
    }
}

@Composable
private fun JoinMethodTabs(manual: Boolean, onJoinCode: () -> Unit, onManual: () -> Unit) {
    TabRow(selectedTabIndex = if (manual) 1 else 0) {
        Tab(
            selected = !manual,
            onClick = onJoinCode,
            text = { Text(stringResource(R.string.join_code_tab)) },
        )
        Tab(
            selected = manual,
            onClick = onManual,
            text = { Text(stringResource(R.string.manual_tab)) },
        )
    }
}

@Composable
private fun EnrollmentRequestSteps(
    request: String,
    requestCode: String,
    showFullRequest: Boolean,
    onCopy: () -> Unit,
    onShare: () -> Unit,
    onToggleRequest: () -> Unit,
) {
    Text(stringResource(R.string.approve_device), style = MaterialTheme.typography.titleMedium)
    Text(stringResource(R.string.approval_instructions))
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Button(onClick = onCopy) { Text(stringResource(R.string.copy_command)) }
        TextButton(onClick = onShare) { Text(stringResource(R.string.share_command)) }
    }
    Text(stringResource(R.string.compare_codes), style = MaterialTheme.typography.titleMedium)
    Text(stringResource(R.string.compare_codes_instructions))
    Text(requestCode, style = MaterialTheme.typography.titleMedium)
    Text(stringResource(R.string.codes_do_not_match))
    Text(
        if (showFullRequest || request.length <= 48) request else request.take(48) + "…",
        style = MaterialTheme.typography.bodySmall,
    )
    if (request.length > 48) {
        TextButton(onClick = onToggleRequest) {
            Text(
                stringResource(
                    if (showFullRequest) R.string.hide_request else R.string.show_request
                )
            )
        }
    }
}

@Composable
private fun ManualJoinForm(
    address: String,
    onAddress: (String) -> Unit,
    masterFingerprint: String,
    onMasterFingerprint: (String) -> Unit,
    hostFingerprint: String?,
    confirmedHost: ConfirmedHost?,
    busy: Boolean,
    onHostConfirmed: (ConfirmedHost) -> Unit,
    onCandidate: (io.github.mtdb.passmesh.core.JoinCandidate) -> Unit,
    onError: (Throwable) -> Unit,
) {
    OutlinedTextField(
        address,
        onAddress,
        label = { Text(stringResource(R.string.repository_address)) },
        modifier = Modifier.fillMaxWidth(),
    )
    OutlinedTextField(
        masterFingerprint,
        onMasterFingerprint,
        label = { Text(stringResource(R.string.master_fingerprint)) },
        modifier = Modifier.fillMaxWidth(),
    )
    Button(
        onClick = {
            val testedAddress = address
            probeHost(
                testedAddress,
                { host ->
                    if (address == testedAddress) onHostConfirmed(host)
                },
                onError,
            )
        },
        enabled = address.isNotBlank() && !busy,
    ) {
        Text(stringResource(R.string.check_host))
    }
    hostFingerprint?.let { Text(stringResource(R.string.host_fingerprint, it)) }
    Button(
        onClick = {
            confirmedHost?.let { host ->
                val reviewedAddress = address
                val reviewedFingerprint = masterFingerprint
                makeManualCandidate(
                    address,
                    masterFingerprint,
                    host,
                    { candidate ->
                        if (
                            address == reviewedAddress && masterFingerprint == reviewedFingerprint
                        ) {
                            onCandidate(candidate)
                        }
                    },
                    onError,
                )
            }
        },
        enabled = confirmedHost != null && !busy,
    ) {
        Text(stringResource(R.string.review_repository))
    }
}

private fun probeHost(
    address: String,
    onHostConfirmed: (ConfirmedHost) -> Unit,
    onError: (Throwable) -> Unit,
) {
    val testedAddress = address
    runWork({ Reader.probeHost(testedAddress) }) { result ->
        result.onSuccess(onHostConfirmed).onFailure(onError)
    }
}

private fun makeManualCandidate(
    address: String,
    fingerprint: String,
    host: ConfirmedHost,
    onCandidate: (io.github.mtdb.passmesh.core.JoinCandidate) -> Unit,
    onError: (Throwable) -> Unit,
) {
    runWork({ Reader.manualJoinCode(address, fingerprint, host) }) { result ->
        result.onSuccess(onCandidate).onFailure(onError)
    }
}

@Composable
private fun JoinCodeForm(
    code: String,
    onCode: (String) -> Unit,
    scanning: Boolean,
    onScanning: (Boolean) -> Unit,
    busy: Boolean,
    onCandidate: (io.github.mtdb.passmesh.core.JoinCandidate) -> Unit,
    onError: (Throwable) -> Unit,
) {
    Button(onClick = { onScanning(!scanning) }) {
        Text(stringResource(if (scanning) R.string.hide_scanner else R.string.scan_code))
    }
    if (scanning)
        QrScanner(
            onCode = { scanned ->
                onCode(scanned)
                onScanning(false)
            },
            onDismiss = { onScanning(false) },
        )
    OutlinedTextField(
        code,
        onCode,
        label = { Text(stringResource(R.string.join_code)) },
        modifier = Modifier.fillMaxWidth(),
        minLines = 3,
        maxLines = 3,
    )
    Button(
        onClick = {
            val requestedCode = code
            runWork({ Reader.readJoinCode(requestedCode) }) { result ->
                result.onSuccess(onCandidate).onFailure(onError)
            }
        },
        enabled = code.isNotBlank() && !busy,
    ) {
        Text(stringResource(R.string.review_join_code))
    }
}

@Composable
private fun CandidateReviewScreen(
    candidate: io.github.mtdb.passmesh.core.JoinCandidate,
    busy: Boolean,
    onBack: () -> Unit,
    onJoin: (io.github.mtdb.passmesh.core.JoinCandidate) -> Unit,
) {
    BackHandler(enabled = !busy, onBack = onBack)
    TextButton(onClick = onBack, enabled = !busy) { Text(stringResource(R.string.edit_join_code)) }
    Text(stringResource(R.string.review_join_title), style = MaterialTheme.typography.titleLarge)
    Text(stringResource(R.string.review_join_instructions))
    Card {
        Column(
            Modifier.fillMaxWidth().padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text(stringResource(R.string.repository_preview, candidate.address))
            Text(
                stringResource(
                    R.string.master_preview,
                    candidate.master.chunked(4).joinToString(" "),
                )
            )
            Text(stringResource(R.string.host_keys_preview, candidate.hostFingerprints))
        }
    }
    Button(onClick = { onJoin(candidate) }, enabled = !busy) {
        Text(stringResource(R.string.confirm_join))
    }
}

@Composable
private fun CatalogScreen(
    index: CatalogIndex,
    folder: String,
    query: String,
    onQuery: (String) -> Unit,
    onFolder: (String) -> Unit,
    onUp: () -> Unit,
    onEntry: (CatalogEntry) -> Unit,
    onLock: () -> Unit,
    busy: Boolean,
    device: ReaderDevice,
    accessGroup: String,
    cacheEpoch: Int,
    onStatus: () -> Unit,
    onSync: () -> Unit,
) {
    var searchResult by
        remember(index) {
            mutableStateOf<Pair<String, List<CatalogEntry>>?>(null)
        }
    var searching by remember(index) { mutableStateOf(false) }
    CatalogSearchEffect(index, query, { searchResult = it }, { searching = it })
    OutlinedTextField(
        query,
        onQuery,
        label = { Text(stringResource(R.string.search)) },
        modifier = Modifier.fillMaxWidth(),
    )
    CatalogToolbar(folder, busy, onUp, onSync, onStatus, onLock)
    CatalogContent(
        index,
        folder,
        query,
        searchResult,
        searching,
        device,
        accessGroup,
        cacheEpoch,
        onFolder,
        onEntry,
    )
}

@Composable
private fun CatalogSearchEffect(
    index: CatalogIndex,
    query: String,
    onResults: (Pair<String, List<CatalogEntry>>?) -> Unit,
    onSearching: (Boolean) -> Unit,
) {
    LaunchedEffect(index, query) {
        if (query.isBlank()) {
            onResults(null)
            onSearching(false)
        } else {
            val requestedQuery = query
            onSearching(true)
            val matches = withContext(Dispatchers.Default) { index.search(requestedQuery) }
            if (query == requestedQuery) {
                onResults(requestedQuery to matches)
                onSearching(false)
            }
        }
    }
}

@Composable
private fun CatalogToolbar(
    folder: String,
    busy: Boolean,
    onUp: () -> Unit,
    onSync: () -> Unit,
    onStatus: () -> Unit,
    onLock: () -> Unit,
) {
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        if (folder.isNotEmpty()) {
            TextButton(onClick = onUp) {
                Text(stringResource(R.string.up))
            }
        }
        TextButton(onClick = onSync, enabled = !busy) { Text(stringResource(R.string.sync)) }
        TextButton(onClick = onStatus) { Text(stringResource(R.string.status)) }
        TextButton(onClick = onLock) { Text(stringResource(R.string.lock)) }
    }
}

@Composable
private fun CatalogContent(
    index: CatalogIndex,
    folder: String,
    query: String,
    searchResult: Pair<String, List<CatalogEntry>>?,
    searching: Boolean,
    device: ReaderDevice,
    accessGroup: String,
    cacheEpoch: Int,
    onFolder: (String) -> Unit,
    onEntry: (CatalogEntry) -> Unit,
) {
    if (query.isBlank()) {
        if (folder.isEmpty() && index.allEntries.isEmpty()) {
            EmptyCatalogGuide(accessGroup)
        } else {
            CatalogRows(index.children(folder), index, device, cacheEpoch, onFolder, onEntry)
        }
    } else {
        SearchResults(query, searchResult, searching, onEntry)
    }
}

@Composable
private fun EmptyCatalogGuide(accessGroup: String) {
    Card {
        Column(
            Modifier.fillMaxWidth().padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text(
                stringResource(R.string.empty_catalog_title),
                style = MaterialTheme.typography.titleMedium,
            )
            Text(stringResource(R.string.empty_catalog_instructions, accessGroup))
            Text("passmesh insert example/account --group ${shellQuote(accessGroup)}")
            Text("passmesh share example/account --group ${shellQuote(accessGroup)}")
            Text(stringResource(R.string.empty_catalog_finish))
        }
    }
}

private fun shellQuote(value: String): String = "'${value.replace("'", "'\\''")}'"

@Composable
private fun SearchResults(
    query: String,
    searchResult: Pair<String, List<CatalogEntry>>?,
    searching: Boolean,
    onEntry: (CatalogEntry) -> Unit,
) {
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
}

@Composable
private fun CatalogRows(
    rows: List<CatalogRow>,
    index: CatalogIndex,
    device: ReaderDevice,
    cacheEpoch: Int,
    onFolder: (String) -> Unit,
    onEntry: (CatalogEntry) -> Unit,
) {
    LazyColumn {
        items(rows, key = { "${it.isFolder}:${it.path}" }) { row ->
            CatalogRowView(row, index.entry(row.path), device, cacheEpoch, onFolder, onEntry)
        }
    }
}

@Composable
private fun CatalogRowView(
    row: CatalogRow,
    entry: CatalogEntry?,
    device: ReaderDevice,
    cacheEpoch: Int,
    onFolder: (String) -> Unit,
    onEntry: (CatalogEntry) -> Unit,
) {
    Row(
        Modifier.fillMaxWidth().padding(4.dp),
        horizontalArrangement = Arrangement.SpaceBetween,
    ) {
        Text(row.path.substringAfterLast('/'), Modifier.weight(1f).padding(12.dp))
        if (!row.isFolder) DownloadIndicator(device, row.path, cacheEpoch)
        if (row.isFolder) {
            TextButton(onClick = { onFolder(row.path) }) {
                Text(stringResource(R.string.open_folder))
            }
        }
        if (!row.isFolder && entry != null) {
            TextButton(onClick = { onEntry(entry) }) {
                Text(stringResource(R.string.open_entry))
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
    LaunchedEffect(device, cacheEpoch) {
        runWork({ device.status() }) { result -> status = result.getOrNull() }
    }
    BackHandler(enabled = showMove) { showMove = false }
    TextButton(onClick = onBack) { Text(stringResource(R.string.back)) }
    Text(stringResource(R.string.status), style = MaterialTheme.typography.titleLarge)
    status?.let { StatusDetails(context, it, locked) }
    RetentionSelector(retentionMillis, busy, onRetentionChanged)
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
private fun StatusDetails(
    context: Context,
    status: io.github.mtdb.passmesh.core.DeviceStatus,
    locked: Boolean,
) {
    Text(stringResource(R.string.status_device_name, status.name))
    Text(stringResource(R.string.status_device_id, status.id))
    Text(stringResource(R.string.status_access_group, status.group))
    Text(stringResource(R.string.status_generation, status.generation))
    val syncTime =
        android.text.format.DateUtils.formatDateTime(
            context,
            status.lastSync * 1_000,
            android.text.format.DateUtils.FORMAT_SHOW_DATE or
                android.text.format.DateUtils.FORMAT_SHOW_TIME,
        )
    Text(stringResource(R.string.status_sync, syncTime))
    Text(stringResource(R.string.status_address, status.address))
    Text(stringResource(R.string.status_master, status.master.chunked(4).joinToString(" ")))
    Text(stringResource(if (locked) R.string.status_locked else R.string.status_unlocked))
    Text(stringResource(R.string.status_cache, status.cacheBytes))
}

@Composable
private fun RetentionSelector(
    retentionMillis: Long,
    busy: Boolean,
    onRetentionChanged: (Long) -> Unit,
) {
    var expanded by remember { mutableStateOf(false) }
    val label =
        retentionOptions.firstOrNull { it.first == retentionMillis }?.second
            ?: R.string.retention_five_minutes
    TextButton(onClick = { expanded = true }, enabled = !busy) {
        Text(stringResource(R.string.status_retention, stringResource(label)))
    }
    DropdownMenu(expanded = expanded, onDismissRequest = { expanded = false }) {
        retentionOptions.forEach { (duration, text) ->
            DropdownMenuItem(
                text = { Text(stringResource(text)) },
                onClick = {
                    expanded = false
                    onRetentionChanged(duration)
                },
            )
        }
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
    OtpExpiryEffect(revealed, retentionMillis, onHide) { nowSeconds = it }
    fun requestUnlock(action: SecretAction) {
        pendingAction = action
        showUnlock = true
    }
    TextButton(onClick = onBack) { Text(stringResource(R.string.back)) }
    Text(entry.path, style = MaterialTheme.typography.titleLarge)
    LazyColumn {
        items(entry.fields, key = { it }) { field ->
            EntryField(
                field = field,
                value = revealed[field],
                nowSeconds = nowSeconds,
                unlocked = unlocked,
                retentionMillis = retentionMillis,
                busy = busy,
                onUnlock = ::requestUnlock,
                onReveal = { onReveal(field) },
                onHide = { onHide(field) },
                onCopy = { onCopy(field) },
            )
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
    BiometricActions(biometricEnabled, busy, onDisableBiometric) {
        showBiometricSetup = true
    }
    storedText?.let { Text(it, style = MaterialTheme.typography.bodySmall) }
    EntryDialogs(
        EntryDialogState(
            showUnlock,
            pendingAction,
            showBiometricSetup,
            busy,
            retentionMillis,
            biometricEnabled,
        ),
        EntryDialogCallbacks(
            onShowUnlock = { showUnlock = it },
            onPendingAction = { pendingAction = it },
            onShowBiometricSetup = { showBiometricSetup = it },
            onUnlock = onUnlock,
            onBiometricUnlock = onBiometricUnlock,
            onEnableBiometric = onEnableBiometric,
        ),
    )
}

private data class EntryDialogState(
    val showUnlock: Boolean,
    val pendingAction: SecretAction?,
    val showBiometricSetup: Boolean,
    val busy: Boolean,
    val retentionMillis: Long,
    val biometricEnabled: Boolean,
)

private data class EntryDialogCallbacks(
    val onShowUnlock: (Boolean) -> Unit,
    val onPendingAction: (SecretAction?) -> Unit,
    val onShowBiometricSetup: (Boolean) -> Unit,
    val onUnlock: (ByteArray, SecretAction) -> Unit,
    val onBiometricUnlock: (SecretAction, (Boolean) -> Unit) -> Unit,
    val onEnableBiometric: (ByteArray) -> Unit,
)

@Composable
private fun EntryDialogs(state: EntryDialogState, callbacks: EntryDialogCallbacks) {
    if (state.showUnlock) UnlockEntryDialog(state, callbacks)
    if (state.showBiometricSetup) BiometricSetupEntryDialog(callbacks)
}

@Composable
private fun UnlockEntryDialog(state: EntryDialogState, callbacks: EntryDialogCallbacks) {
    UnlockDialog(
        action = state.pendingAction ?: SecretAction.ShowStored,
        biometricEnabled = state.biometricEnabled,
        busy = state.busy,
        retentionMillis = state.retentionMillis,
        onDismiss = {
            callbacks.onShowUnlock(false)
            callbacks.onPendingAction(null)
        },
        onUnlock = { bytes, action ->
            callbacks.onUnlock(bytes, action)
            callbacks.onShowUnlock(false)
        },
        onBiometricUnlock = { action, finish ->
            callbacks.onBiometricUnlock(action) { success ->
                if (success) {
                    callbacks.onShowUnlock(false)
                    callbacks.onPendingAction(null)
                }
                finish(success)
            }
        },
    )
}

@Composable
private fun BiometricSetupEntryDialog(callbacks: EntryDialogCallbacks) {
    BiometricSetupDialog(
        onDismiss = { callbacks.onShowBiometricSetup(false) },
        onEnable = {
            callbacks.onEnableBiometric(it)
            callbacks.onShowBiometricSetup(false)
        },
    )
}

@Composable
private fun OtpExpiryEffect(
    revealed: Map<String, VerifiedField>,
    retentionMillis: Long,
    onHide: (String) -> Unit,
    onTick: (Long) -> Unit,
) {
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
            onTick(current)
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
}

@Composable
private fun EntryField(
    field: String,
    value: VerifiedField?,
    nowSeconds: Long,
    unlocked: Boolean,
    retentionMillis: Long,
    busy: Boolean,
    onUnlock: (SecretAction) -> Unit,
    onReveal: () -> Unit,
    onHide: () -> Unit,
    onCopy: () -> Unit,
) {
    Column(Modifier.fillMaxWidth().padding(vertical = 8.dp)) {
        Text(field, style = MaterialTheme.typography.titleMedium)
        value?.let { EntryValue(it, nowSeconds) }
        EntryFieldActions(
            EntryFieldState(field, value != null, unlocked, retentionMillis, busy),
            EntryFieldCallbacks(onUnlock, onReveal, onHide, onCopy),
        )
    }
}

@Composable
private fun EntryValue(value: VerifiedField, nowSeconds: Long) {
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

private data class EntryFieldState(
    val field: String,
    val fieldShown: Boolean,
    val unlocked: Boolean,
    val retentionMillis: Long,
    val busy: Boolean,
)

private data class EntryFieldCallbacks(
    val onUnlock: (SecretAction) -> Unit,
    val onReveal: () -> Unit,
    val onHide: () -> Unit,
    val onCopy: () -> Unit,
)

@Composable
private fun EntryFieldActions(state: EntryFieldState, callbacks: EntryFieldCallbacks) {
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        if (state.fieldShown) {
            TextButton(onClick = callbacks.onHide) { Text(stringResource(R.string.hide)) }
            TextButton(
                onClick = {
                    if (state.retentionMillis == 0L || !state.unlocked) {
                        callbacks.onUnlock(SecretAction.Copy(state.field))
                    } else callbacks.onCopy()
                }
            ) {
                Text(stringResource(R.string.copy))
            }
        } else {
            TextButton(
                onClick = {
                    if (state.unlocked && state.retentionMillis > 0) callbacks.onReveal()
                    else callbacks.onUnlock(SecretAction.Reveal(state.field))
                },
                enabled = !state.busy,
            ) {
                Text(stringResource(R.string.reveal))
            }
        }
    }
}

@Composable
private fun BiometricActions(
    biometricEnabled: Boolean,
    busy: Boolean,
    onDisable: () -> Unit,
    onSetup: () -> Unit,
) {
    if (biometricEnabled) {
        TextButton(onClick = onDisable, enabled = !busy) {
            Text(stringResource(R.string.disable_biometric))
        }
    } else {
        TextButton(onClick = onSetup, enabled = !busy) {
            Text(stringResource(R.string.enable_biometric))
        }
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
    val command = enrollmentCommand(request)
    ClipboardExpiry.copy(context, command, sensitive = false)
}

private fun shareRequest(context: Context, request: String) {
    val command = enrollmentCommand(request)
    context.startActivity(
        Intent.createChooser(
            Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, command),
            context.getString(R.string.share_command),
        )
    )
}

internal fun enrollmentCommand(request: String): String = "passmesh device add $request"

@Composable
private fun RepositoryMoveScreen(
    busy: Boolean,
    onMoveManual: (String, ConfirmedHost) -> Unit,
    onMoveCode: (JoinCandidate) -> Unit,
    onError: (Throwable) -> Unit,
) {
    var manual by remember { mutableStateOf(false) }
    TextButton(
        onClick = {
            manual = !manual
        }
    ) {
        Text(stringResource(if (manual) R.string.use_join_code else R.string.enter_manually))
    }
    if (manual) {
        ManualRepositoryMove(busy, onMoveManual, onError)
    } else {
        RepositoryCodeMove(busy, onMoveCode, onError)
    }
}

@Composable
private fun ManualRepositoryMove(
    busy: Boolean,
    onMove: (String, ConfirmedHost) -> Unit,
    onError: (Throwable) -> Unit,
) {
    var address by remember { mutableStateOf("") }
    var confirmedHost by remember { mutableStateOf<ConfirmedHost?>(null) }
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
        Button(onClick = { onMove(address, host) }, enabled = !busy) {
            Text(stringResource(R.string.move_and_sync))
        }
    }
}

@Composable
private fun RepositoryCodeMove(
    busy: Boolean,
    onMove: (JoinCandidate) -> Unit,
    onError: (Throwable) -> Unit,
) {
    var code by remember { mutableStateOf("") }
    var candidate by remember { mutableStateOf<JoinCandidate?>(null) }
    var scanning by remember { mutableStateOf(false) }
    Button(onClick = { scanning = !scanning }) {
        Text(stringResource(if (scanning) R.string.hide_scanner else R.string.scan_code))
    }
    if (scanning)
        QrScanner(
            onCode = {
                code = it
                candidate = null
                scanning = false
            },
            onDismiss = { scanning = false },
        )
    OutlinedTextField(
        code,
        {
            code = it
            candidate = null
        },
        label = { Text(stringResource(R.string.join_code)) },
        modifier = Modifier.fillMaxWidth(),
        minLines = 2,
    )
    Button(
        onClick = {
            val submitted = code
            runWork({ Reader.readJoinCode(submitted) }) { result ->
                result.onSuccess { candidate = it }.onFailure(onError)
            }
        },
        enabled = code.isNotBlank() && !busy,
    ) {
        Text(stringResource(R.string.review_repository))
    }
    candidate?.let { RepositoryPreview(it, busy, onMove) }
}

@Composable
private fun RepositoryPreview(
    candidate: JoinCandidate,
    busy: Boolean,
    onMove: (JoinCandidate) -> Unit,
) {
    Text(stringResource(R.string.repository_preview, candidate.address))
    Text(
        stringResource(
            R.string.master_preview,
            candidate.master.chunked(4).joinToString(" "),
        )
    )
    Button(onClick = { onMove(candidate) }, enabled = !busy) {
        Text(stringResource(R.string.confirm_move))
    }
}
