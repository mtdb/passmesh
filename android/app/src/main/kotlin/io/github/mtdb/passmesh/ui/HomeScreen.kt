package io.github.mtdb.passmesh.ui

import android.content.ClipData
import android.content.Context
import android.content.Intent
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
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
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Tab
import androidx.compose.material3.TabRow
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import io.github.mtdb.passmesh.R
import io.github.mtdb.passmesh.core.ConfirmedHost
import io.github.mtdb.passmesh.core.JoinCandidate
import io.github.mtdb.passmesh.core.Reader
import io.github.mtdb.passmesh.core.ReaderDevice
import io.github.mtdb.passmesh.core.VerifiedField

@Composable
fun HomeScreen() {
    val context = LocalContext.current
    val home = remember { HomeState(context) }
    val inspectorUi = remember { InspectorUiState() }
    val unlockTitle = stringResource(R.string.unlock_title)
    val enableBiometricTitle = stringResource(R.string.enable_biometric)
    val busyDescription = stringResource(R.string.operation_in_progress)
    val enrollmentScroll = rememberScrollState()

    HomeLifecycle(home)

    Scaffold(topBar = { HomeTopBar(home, inspectorUi) }) { padding ->
        HomeScaffoldContent(
            home,
            context,
            padding,
            enrollmentScroll,
            busyDescription,
            unlockTitle,
            enableBiometricTitle,
            inspectorUi,
        )
    }
}

@Composable
private fun HomeTopBar(home: HomeState, inspectorUi: InspectorUiState) {
    when {
        home.showsCatalog -> CatalogTopBar(home)
        home.showsInspector -> {
            InspectorToolbar(
                entry = home.navigation.selected!!,
                rawVisible = home.storedText != null,
                storedText = home.storedText,
                busy = home.busy,
                revealed = home.revealed,
                biometricEnabled = home.biometricEnabled,
                onBack = {
                    if (home.storedText != null) home.hideStored() else home.navigation.closeEntry()
                },
                onLock = home::lock,
                onAction = { inspectorUi.requestedAction = it },
                onHide = home::hide,
                onSetupBiometric = { inspectorUi.requestBiometricSetup = true },
                onDisableBiometric = home::disableBiometric,
            )
        }
    }
}

@Composable
private fun HomeScaffoldContent(
    home: HomeState,
    context: Context,
    padding: PaddingValues,
    enrollmentScroll: androidx.compose.foundation.ScrollState,
    busyDescription: String,
    unlockTitle: String,
    enableBiometricTitle: String,
    inspectorUi: InspectorUiState,
) {
    if (home.showsCatalog || home.showsInspector) {
        CatalogLayout(
            home,
            padding,
            busyDescription,
            unlockTitle,
            enableBiometricTitle,
            inspectorUi,
        )
    } else {
        HomeOnboardingLayout(
            home,
            context,
            padding,
            enrollmentScroll,
            busyDescription,
            unlockTitle,
            enableBiometricTitle,
            inspectorUi,
        )
    }
}

@Composable
private fun HomeOnboardingLayout(
    home: HomeState,
    context: Context,
    padding: PaddingValues,
    enrollmentScroll: androidx.compose.foundation.ScrollState,
    busyDescription: String,
    unlockTitle: String,
    enableBiometricTitle: String,
    inspectorUi: InspectorUiState,
) {
    val scrollForm = home.device != null && home.index == null && !home.joined
    Column(
        Modifier.fillMaxSize()
            .padding(padding)
            .then(if (scrollForm) Modifier.verticalScroll(enrollmentScroll) else Modifier)
            .padding(20.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        PassmeshName(MaterialTheme.typography.headlineMedium)
        HomeMessage(home)
        HomeRoute(home, context, busyDescription, unlockTitle, enableBiometricTitle, inspectorUi)
        ReenrollDialog(home)
    }
}

@Composable
private fun HomeLifecycle(home: HomeState) {
    val lifecycleOwner = LocalLifecycleOwner.current
    DisposableEffect(home) { onDispose(home::dispose) }
    DisposableEffect(home, lifecycleOwner) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_STOP) home.lock()
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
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
}

/** The folder view uses the app bar; status, entries and enrollment keep the plain layout. */
private val HomeState.showsCatalog: Boolean
    get() = device != null && index != null && !navigation.showStatus && navigation.selected == null

private val HomeState.showsInspector: Boolean
    get() = device != null && index != null && !navigation.showStatus && navigation.selected != null

private class InspectorUiState {
    var requestedAction by mutableStateOf<SecretAction?>(null)
    var requestBiometricSetup by mutableStateOf(false)
}

// The list and search bar span the full width; the app bar handles the status bar inset.
@Composable
private fun CatalogLayout(
    home: HomeState,
    padding: PaddingValues,
    busyDescription: String,
    unlockTitle: String,
    enableBiometricTitle: String,
    inspectorUi: InspectorUiState,
) {
    Column(Modifier.fillMaxSize().padding(padding).consumeWindowInsets(padding).imePadding()) {
        if (home.navigation.selected == null || home.navigation.showStatus) {
            Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp)) { HomeMessage(home) }
        }
        if (home.navigation.selected != null && !home.navigation.showStatus) {
            EntryRoute(home, unlockTitle, enableBiometricTitle, inspectorUi, Modifier.weight(1f))
        } else if (home.busy) {
            BusyIndicator(busyDescription, Modifier.padding(16.dp))
        } else {
            CatalogRoutes(home, unlockTitle, enableBiometricTitle, inspectorUi)
        }
        ReenrollDialog(home)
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
    inspectorUi: InspectorUiState,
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
        else -> CatalogRoutes(home, unlockTitle, enableBiometricTitle, inspectorUi)
    }
}

// Composed before the screens, so their own back handlers, such as closing a scanner, run first.
@Composable
private fun CatalogRoutes(
    home: HomeState,
    unlockTitle: String,
    enableBiometricTitle: String,
    inspectorUi: InspectorUiState,
) {
    val navigation = home.navigation
    BackHandler(enabled = navigation.canGoBack, onBack = navigation::back)
    when {
        navigation.showStatus -> StatusRoute(home)
        navigation.selected == null -> CatalogRoute(home)
        else -> EntryRoute(home, unlockTitle, enableBiometricTitle, inspectorUi)
    }
}

@Composable
private fun BusyIndicator(description: String, modifier: Modifier = Modifier) {
    CircularProgressIndicator(modifier.semantics { contentDescription = description })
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
        onEntry = { navigation.selected = it },
        device = device,
        accessGroup = device.status().group,
        cacheEpoch = home.cacheEpoch,
    )
}

@Composable
private fun CatalogTopBar(home: HomeState) {
    val navigation = home.navigation
    CatalogTopAppBar(
        folder = navigation.currentFolder,
        busy = home.busy,
        onUp = navigation::up,
        onSync = home::sync,
        onLock = home::lock,
        onStatus = { navigation.showStatus = true },
    )
}

@Composable
private fun EntryRoute(
    home: HomeState,
    unlockTitle: String,
    enableBiometricTitle: String,
    inspectorUi: InspectorUiState,
    modifier: Modifier = Modifier,
) {
    val entry = home.navigation.selected ?: return
    EntryScreen(
        entry = entry,
        unlocked = home.unlocked != null,
        retentionMillis = home.retentionMillis,
        revealed = home.revealed,
        busy = home.busy,
        onFolder = { folder ->
            home.navigation.openFolder(folder)
        },
        onUnlock = { passphrase, action -> home.passphraseAction(entry.path, passphrase, action) },
        onReveal = { field -> home.reveal(field, entry.path) },
        onHide = { field -> home.hide(field) },
        onCopy = home::copy,
        storedText = home.storedText,
        onStored = home::showStored,
        onHideStored = home::hideStored,
        biometricEnabled = home.biometricEnabled,
        inspectorUi = inspectorUi,
        modifier = modifier,
        errorContent = { HomeMessage(home) },
        onBiometricUnlock = { action, finish ->
            home.biometricUnlock(entry.path, action, unlockTitle, finish)
        },
        onEnableBiometric = { passphrase ->
            home.enableBiometric(passphrase, enableBiometricTitle)
        },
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
    onFolder: (String) -> Unit,
    onUnlock: (ByteArray, SecretAction) -> Unit,
    onReveal: (String) -> Unit,
    onHide: (String) -> Unit,
    onCopy: (String) -> Unit,
    storedText: String?,
    onStored: () -> Unit,
    onHideStored: () -> Unit,
    biometricEnabled: Boolean,
    inspectorUi: InspectorUiState,
    modifier: Modifier = Modifier,
    errorContent: @Composable () -> Unit,
    onBiometricUnlock: (SecretAction, (Boolean) -> Unit) -> Unit,
    onEnableBiometric: (ByteArray) -> Unit,
) {
    var showUnlock by remember { mutableStateOf(false) }
    var pendingAction by remember { mutableStateOf<SecretAction?>(null) }
    var showBiometricSetup by remember { mutableStateOf(false) }
    val rawVisible = storedText != null
    var nowSeconds by remember { mutableLongStateOf(System.currentTimeMillis() / 1000) }
    OtpExpiryEffect(revealed, retentionMillis, onHide) { nowSeconds = it }
    fun requestUnlock(action: SecretAction) {
        pendingAction = action
        showUnlock = true
    }
    LaunchedEffect(inspectorUi.requestedAction) {
        inspectorUi.requestedAction?.let { action ->
            if (action == SecretAction.ShowStored && unlocked && retentionMillis > 0) onStored()
            else requestUnlock(action)
            inspectorUi.requestedAction = null
        }
    }
    LaunchedEffect(inspectorUi.requestBiometricSetup) {
        if (inspectorUi.requestBiometricSetup) {
            showBiometricSetup = true
            inspectorUi.requestBiometricSetup = false
        }
    }
    BackHandler(enabled = rawVisible, onBack = onHideStored)
    EntryInspectorBody(
        modifier = modifier,
        entry = entry,
        rawVisible = rawVisible,
        storedText = storedText,
        revealed = revealed,
        nowSeconds = nowSeconds,
        unlocked = unlocked,
        retentionMillis = retentionMillis,
        busy = busy,
        onHide = onHide,
        onReveal = onReveal,
        onCopy = onCopy,
        onUnlock = ::requestUnlock,
        onHideRaw = onHideStored,
        onStored = {
            if (unlocked && retentionMillis > 0) onStored()
            else requestUnlock(SecretAction.ShowStored)
        },
        onFolder = onFolder,
        onError = errorContent,
    )
    InspectorDialogHost(
        showUnlock = showUnlock,
        pendingAction = pendingAction,
        showBiometricSetup = showBiometricSetup,
        busy = busy,
        retentionMillis = retentionMillis,
        biometricEnabled = biometricEnabled,
        onShowUnlock = { showUnlock = it },
        onPendingAction = { pendingAction = it },
        onShowBiometricSetup = { showBiometricSetup = it },
        onUnlock = onUnlock,
        onBiometricUnlock = onBiometricUnlock,
        onEnableBiometric = onEnableBiometric,
    )
}

@Composable
private fun InspectorDialogHost(
    showUnlock: Boolean,
    pendingAction: SecretAction?,
    showBiometricSetup: Boolean,
    busy: Boolean,
    retentionMillis: Long,
    biometricEnabled: Boolean,
    onShowUnlock: (Boolean) -> Unit,
    onPendingAction: (SecretAction?) -> Unit,
    onShowBiometricSetup: (Boolean) -> Unit,
    onUnlock: (ByteArray, SecretAction) -> Unit,
    onBiometricUnlock: (SecretAction, (Boolean) -> Unit) -> Unit,
    onEnableBiometric: (ByteArray) -> Unit,
) {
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
            onShowUnlock,
            onPendingAction,
            onShowBiometricSetup,
            onUnlock,
            onBiometricUnlock,
            onEnableBiometric,
        ),
    )
}

@Composable
private fun InspectorToolbar(
    entry: CatalogEntry,
    rawVisible: Boolean,
    storedText: String?,
    busy: Boolean,
    revealed: Map<String, VerifiedField>,
    biometricEnabled: Boolean,
    onBack: () -> Unit,
    onLock: () -> Unit,
    onAction: (SecretAction) -> Unit,
    onHide: (String) -> Unit,
    onSetupBiometric: () -> Unit,
    onDisableBiometric: () -> Unit,
) {
    val context = LocalContext.current
    TopAppBar(
        title = {
            Text(
                entry.path.substringAfterLast('/'),
                style = MaterialTheme.typography.titleLarge,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        },
        navigationIcon = {
            IconButton(onClick = onBack, enabled = !busy) {
                Icon(
                    painterResource(R.drawable.ic_arrow_back),
                    contentDescription = stringResource(R.string.back),
                )
            }
        },
        actions = {
            if (rawVisible && storedText != null) {
                IconButton(
                    onClick = { copyStoredText(context, storedText) },
                    enabled = !busy,
                ) {
                    Icon(
                        painterResource(R.drawable.ic_content_copy),
                        contentDescription = stringResource(R.string.copy),
                    )
                }
            }
            IconButton(onClick = onLock, enabled = !busy) {
                Icon(
                    painterResource(R.drawable.ic_lock),
                    contentDescription = stringResource(R.string.lock),
                )
            }
            InspectorOverflowMenu(
                entry = entry,
                busy = busy,
                revealed = revealed,
                rawVisible = rawVisible,
                biometricEnabled = biometricEnabled,
                onBack = onBack,
                onAction = onAction,
                onHide = onHide,
                onSetupBiometric = onSetupBiometric,
                onDisableBiometric = onDisableBiometric,
            )
        },
    )
}

@Composable
private fun InspectorOverflowMenu(
    entry: CatalogEntry,
    busy: Boolean,
    revealed: Map<String, VerifiedField>,
    rawVisible: Boolean,
    biometricEnabled: Boolean,
    onBack: () -> Unit,
    onAction: (SecretAction) -> Unit,
    onHide: (String) -> Unit,
    onSetupBiometric: () -> Unit,
    onDisableBiometric: () -> Unit,
) {
    val context = LocalContext.current
    var expanded by remember { mutableStateOf(false) }
    Box {
        IconButton(onClick = { expanded = true }, enabled = !busy) {
            Icon(
                painterResource(R.drawable.ic_more_vert),
                contentDescription = stringResource(R.string.more_options),
            )
        }
        DropdownMenu(expanded = expanded, onDismissRequest = { expanded = false }) {
            InspectorMenuItem(if (rawVisible) R.string.hide else R.string.show_as_stored) {
                expanded = false
                if (rawVisible) onBack() else onAction(SecretAction.ShowStored)
            }
            InspectorMenuItem(R.string.copy_entry_path) {
                expanded = false
                copyEntryPath(context, entry.path)
            }
            InspectorMenuItem(R.string.hide_all_fields, enabled = revealed.isNotEmpty()) {
                expanded = false
                revealed.keys.toList().forEach(onHide)
            }
            InspectorMenuItem(
                if (biometricEnabled) R.string.disable_biometric else R.string.enable_biometric
            ) {
                expanded = false
                if (biometricEnabled) onDisableBiometric() else onSetupBiometric()
            }
        }
    }
}

@Composable
private fun InspectorMenuItem(label: Int, enabled: Boolean = true, onClick: () -> Unit) {
    DropdownMenuItem(
        text = { Text(stringResource(label)) },
        enabled = enabled,
        onClick = onClick,
    )
}

private fun copyEntryPath(context: Context, path: String) {
    context
        .getSystemService(android.content.ClipboardManager::class.java)
        .setPrimaryClip(ClipData.newPlainText(null, path))
}

private fun copyStoredText(context: Context, value: String) {
    ClipboardExpiry.copy(context, value, sensitive = true)
    android.widget.Toast.makeText(context, R.string.copied, android.widget.Toast.LENGTH_SHORT)
        .show()
}

@Composable
private fun EntryBreadcrumbs(path: String, onFolder: (String) -> Unit) {
    val scroll = rememberScrollState()
    val paths = path.split('/')
    LaunchedEffect(path, scroll.maxValue) { scroll.scrollTo(scroll.maxValue) }
    Row(
        Modifier.fillMaxWidth().padding(horizontal = 16.dp).horizontalScroll(scroll),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        IconButton(onClick = { onFolder("") }, modifier = Modifier.size(48.dp)) {
            Icon(
                painterResource(R.drawable.ic_home),
                contentDescription = stringResource(R.string.catalog_top),
                modifier = Modifier.size(24.dp),
                tint = MaterialTheme.colorScheme.primary,
            )
        }
        paths.forEachIndexed { index, segment ->
            Icon(
                painterResource(R.drawable.ic_chevron_right),
                contentDescription = null,
                modifier = Modifier.size(16.dp),
                tint = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            if (index == paths.lastIndex) {
                Text(
                    segment,
                    modifier = Modifier.padding(horizontal = 8.dp),
                    style = MaterialTheme.typography.labelLarge,
                    color = MaterialTheme.colorScheme.onSurface,
                    maxLines = 1,
                )
            } else {
                Text(
                    segment,
                    modifier =
                        Modifier.heightIn(min = 48.dp)
                            .clickable(role = Role.Button) {
                                onFolder(paths.take(index + 1).joinToString("/"))
                            }
                            .padding(horizontal = 8.dp),
                    style = MaterialTheme.typography.labelLarge,
                    color = MaterialTheme.colorScheme.primary,
                    maxLines = 1,
                )
            }
        }
    }
}

@Composable
private fun EntryInspectorBody(
    modifier: Modifier = Modifier,
    entry: CatalogEntry,
    rawVisible: Boolean,
    storedText: String?,
    revealed: Map<String, VerifiedField>,
    nowSeconds: Long,
    unlocked: Boolean,
    retentionMillis: Long,
    busy: Boolean,
    onHide: (String) -> Unit,
    onReveal: (String) -> Unit,
    onCopy: (String) -> Unit,
    onUnlock: (SecretAction) -> Unit,
    onHideRaw: () -> Unit,
    onStored: () -> Unit,
    onFolder: (String) -> Unit,
    onError: @Composable () -> Unit,
) {
    LazyColumn(modifier = modifier.fillMaxSize()) {
        item(key = "breadcrumbs") { EntryBreadcrumbs(entry.path, onFolder) }
        item(key = "field-count") {
            Text(
                pluralStringResource(
                    R.plurals.entry_field_count,
                    entry.fields.size,
                    entry.fields.size,
                ),
                modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp),
                style = MaterialTheme.typography.labelLarge,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        item(key = "message") { onError() }
        if (rawVisible) {
            item(key = "raw-text") {
                if (storedText != null) {
                    Text(
                        storedText,
                        modifier = Modifier.fillMaxWidth().padding(16.dp),
                        style =
                            MaterialTheme.typography.bodyLarge.copy(
                                fontFamily = androidx.compose.ui.text.font.FontFamily.Monospace
                            ),
                    )
                    TextButton(
                        onClick = onHideRaw,
                        modifier = Modifier.padding(horizontal = 16.dp),
                    ) {
                        Text(stringResource(R.string.hide))
                    }
                }
            }
        } else {
            items(entry.fields, key = { it }) { field ->
                SecretFieldRow(
                    name = field,
                    value = revealed[field],
                    nowSeconds = nowSeconds,
                    busy = busy,
                    onToggleVisibility = {
                        if (revealed[field] != null) onHide(field)
                        else if (unlocked && retentionMillis > 0) onReveal(field)
                        else onUnlock(SecretAction.Reveal(field))
                    },
                    onCopy = {
                        if (retentionMillis == 0L || !unlocked) {
                            onUnlock(SecretAction.Copy(field))
                        } else onCopy(field)
                    },
                )
            }
            item(key = "show-as-stored") {
                ShowAsStoredRow(onClick = onStored, enabled = !busy)
            }
        }
    }
}

@Composable
private fun ShowAsStoredRow(onClick: () -> Unit, enabled: Boolean) {
    Row(
        modifier =
            Modifier.fillMaxWidth()
                .heightIn(min = 64.dp)
                .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
                .padding(horizontal = 16.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Icon(
            painterResource(R.drawable.ic_code),
            contentDescription = null,
            modifier = Modifier.size(24.dp),
            tint = MaterialTheme.colorScheme.primary,
        )
        Text(
            stringResource(R.string.show_as_stored),
            modifier = Modifier.weight(1f),
            style = MaterialTheme.typography.bodyLarge,
            color = MaterialTheme.colorScheme.primary,
        )
        Icon(
            painterResource(R.drawable.ic_chevron_right),
            contentDescription = null,
            modifier = Modifier.size(24.dp),
            tint = MaterialTheme.colorScheme.primary,
        )
    }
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
private fun SecretFieldRow(
    name: String,
    value: VerifiedField?,
    nowSeconds: Long,
    busy: Boolean,
    onToggleVisibility: () -> Unit,
    onCopy: () -> Unit,
) {
    Column(Modifier.fillMaxWidth()) {
        Row(
            modifier =
                Modifier.fillMaxWidth()
                    .heightIn(min = 72.dp)
                    .padding(horizontal = 16.dp, vertical = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(
                modifier = Modifier.weight(1f),
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                Text(
                    name,
                    style = MaterialTheme.typography.labelLarge,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                if (value != null) EntryValue(value, nowSeconds)
                else {
                    val hiddenDescription = stringResource(R.string.field_value_hidden)
                    Text(
                        "••••••••••••",
                        style = MaterialTheme.typography.bodyLarge,
                        color = MaterialTheme.colorScheme.onSurface,
                        softWrap = true,
                        modifier =
                            Modifier.semantics {
                                contentDescription = hiddenDescription
                            },
                    )
                }
            }
            IconButton(
                onClick = onToggleVisibility,
                enabled = !busy,
                modifier = Modifier.size(48.dp),
            ) {
                Icon(
                    painterResource(
                        if (value != null) R.drawable.ic_visibility_off
                        else R.drawable.ic_visibility
                    ),
                    contentDescription =
                        stringResource(
                            if (value != null) R.string.hide_field else R.string.reveal_field,
                            name,
                        ),
                    modifier = Modifier.size(24.dp),
                    tint = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            IconButton(
                onClick = onCopy,
                enabled = !busy,
                modifier = Modifier.size(48.dp),
            ) {
                Icon(
                    painterResource(R.drawable.ic_content_copy),
                    contentDescription = stringResource(R.string.copy_field, name),
                    modifier = Modifier.size(24.dp),
                    tint = MaterialTheme.colorScheme.primary,
                )
            }
        }
        HorizontalDivider(
            modifier = Modifier.padding(horizontal = 16.dp),
            thickness = 1.dp,
            color = MaterialTheme.colorScheme.outlineVariant,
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
        },
        style = MaterialTheme.typography.bodyLarge,
        color = MaterialTheme.colorScheme.onSurface,
        softWrap = true,
    )
    if (code != null) {
        Text(
            stringResource(R.string.otp_seconds, code.secondsLeft),
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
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
