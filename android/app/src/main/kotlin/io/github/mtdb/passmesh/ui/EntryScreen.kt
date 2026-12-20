package io.github.mtdb.passmesh.ui

import androidx.activity.compose.BackHandler
import androidx.activity.compose.LocalActivity
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import io.github.mtdb.passmesh.R
import io.github.mtdb.passmesh.core.CatalogEntry
import io.github.mtdb.passmesh.core.VerifiedField
import kotlinx.coroutines.delay

/** The open entry's app bar: its local name, Back, Lock and the overflow menu. */
@Composable
internal fun EntryTopBar(home: HomeState) {
    val entry = home.navigation.selected ?: return
    val rawVisible = home.storedText != null
    val onBack = { if (rawVisible) home.hideStored() else home.navigation.closeEntry() }
    TopAppBar(
        title = {
            Text(
                localName(entry.path),
                style = MaterialTheme.typography.titleLarge,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        },
        navigationIcon = {
            ActionIcon(R.drawable.ic_arrow_back, R.string.back, !home.busy, onBack)
        },
        actions = {
            if (rawVisible) {
                ActionIcon(R.drawable.ic_content_copy, R.string.copy, !home.busy) {
                    home.copyStoredText()
                }
            }
            ActionIcon(
                lockIcon(home.unlocked != null),
                lockLabel(home.unlocked != null),
                !home.busy,
                home::lock,
            )
            EntryOverflowMenu(home, rawVisible, onBack)
        },
    )
}

@Composable
private fun EditEntryDialog(
    path: String,
    initial: List<Pair<String, ByteArray>>,
    lockEpoch: Long,
    pending: Boolean,
    onDismiss: () -> Unit,
    onSave: (List<Pair<String, SecretChars>>) -> Unit,
) {
    val fields =
        remember(initial) {
            mutableStateListOf(
                *initial
                    .map { (name, value) ->
                        try {
                            EditField(name, SecretChars(value.decodeToString().toCharArray()))
                        } finally {
                            value.fill(0)
                        }
                    }
                    .toTypedArray()
            )
        }
    var visible by remember { mutableStateOf(false) }
    fun clearDraft() {
        fields.indices.forEach { index ->
            fields[index].value.clear()
            fields[index] = fields[index].copy(name = "")
        }
        fields.clear()
        onDismiss()
    }
    LaunchedEffect(lockEpoch) {
        clearDraft()
    }
    LaunchedEffect(pending) { if (pending) clearDraft() }
    AlertDialog(
        onDismissRequest = ::clearDraft,
        title = { Text(stringResource(R.string.edit_entry)) },
        text = {
            LazyColumn {
                item { Text(path, modifier = Modifier.padding(bottom = 8.dp)) }
                items(fields.size) { index ->
                    val field = fields[index]
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        OutlinedTextField(
                            value = field.name,
                            onValueChange = { fields[index] = field.copy(name = it) },
                            label = { Text(stringResource(R.string.field_name)) },
                            modifier = Modifier.weight(1f),
                            singleLine = true,
                        )
                        Spacer(Modifier.width(6.dp))
                        TextButton(onClick = { visible = !visible }) {
                            Text(
                                if (visible) stringResource(R.string.hide)
                                else stringResource(R.string.show)
                            )
                        }
                        TextButton(
                            onClick = {
                                field.value.clear()
                                fields[index] = field.copy(name = "")
                                fields.removeAt(index)
                            }
                        ) {
                            Text("−")
                        }
                    }
                    OutlinedTextField(
                        value = field.value.display(),
                        onValueChange = {
                            field.value.replace(it)
                            fields[index] = field.copy()
                        },
                        label = { Text(field.name) },
                        visualTransformation =
                            if (visible) androidx.compose.ui.text.input.VisualTransformation.None
                            else androidx.compose.ui.text.input.PasswordVisualTransformation(),
                        keyboardOptions =
                            KeyboardOptions(
                                keyboardType = KeyboardType.Password,
                                autoCorrectEnabled = false,
                            ),
                        modifier = Modifier.fillMaxWidth(),
                        singleLine = true,
                    )
                }
                item {
                    Button(onClick = { fields.add(EditField("", SecretChars())) }) {
                        Text(stringResource(R.string.add_field))
                    }
                }
            }
        },
        confirmButton = {
            TextButton(
                enabled = fields.isNotEmpty() && fields.all { it.name.isNotBlank() },
                onClick = {
                    onSave(fields.map { it.name to it.value })
                },
            ) {
                Text(stringResource(R.string.save))
            }
        },
        dismissButton = {
            TextButton(onClick = ::clearDraft) { Text(stringResource(R.string.cancel)) }
        },
    )
}

private data class EditField(val name: String, val value: SecretChars)

@Composable
private fun ActionIcon(icon: Int, label: Int, enabled: Boolean, onClick: () -> Unit) {
    IconButton(onClick = onClick, enabled = enabled) {
        Icon(painterResource(icon), contentDescription = stringResource(label))
    }
}

@Composable
private fun EntryOverflowMenu(home: HomeState, rawVisible: Boolean, onHideRaw: () -> Unit) {
    var expanded by remember { mutableStateOf(false) }
    var confirmDelete by remember { mutableStateOf(false) }
    val selected = home.navigation.selected
    val close = { expanded = false }
    Box {
        ActionIcon(R.drawable.ic_more_vert, R.string.more_options, !home.busy) { expanded = true }
        DropdownMenu(expanded = expanded, onDismissRequest = close) {
            if (rawVisible) MenuItem(R.string.hide, close, onClick = onHideRaw)
            else MenuItem(R.string.show_as_stored, close) { home.request(SecretAction.ShowStored) }
            MenuItem(R.string.copy_entry_path, close, onClick = home::copyEntryPath)
            if (home.device?.access() == "write" && selected != null) {
                MenuItem(R.string.edit_entry, close) {
                    home.request(SecretAction.LoadForEdit(selected))
                }
                MenuItem(R.string.delete_entry, close) { confirmDelete = true }
            }
            MenuItem(R.string.hide_all_fields, close, home.revealed.isNotEmpty(), home::hideAll)
            if (home.biometricEnabled) {
                MenuItem(R.string.disable_biometric, close, onClick = home::disableBiometric)
            } else {
                MenuItem(R.string.enable_biometric, close) { home.showBiometricSetup = true }
            }
        }
    }
    if (confirmDelete && selected != null) {
        AlertDialog(
            onDismissRequest = { confirmDelete = false },
            title = { Text(stringResource(R.string.delete_entry)) },
            text = { Text(stringResource(R.string.delete_entry_confirmation, selected.path)) },
            confirmButton = {
                TextButton(
                    onClick = {
                        confirmDelete = false
                        home.request(
                            SecretAction.Propose("delete", selected.id, selected.path, ByteArray(0))
                        )
                    }
                ) {
                    Text(stringResource(R.string.delete_entry))
                }
            },
            dismissButton = {
                TextButton(onClick = { confirmDelete = false }) {
                    Text(stringResource(R.string.cancel))
                }
            },
        )
    }
    home.editorFields?.let { fields ->
        EditEntryDialog(
            path = selected?.path.orEmpty(),
            initial = fields,
            lockEpoch = home.lockEpoch,
            pending = home.message == R.string.proposal_waiting,
            onDismiss = home::clearEditor,
            onSave = { updated -> selected?.let { home.updateProposal(it, updated) } },
        )
    }
}

@Composable
private fun MenuItem(label: Int, close: () -> Unit, enabled: Boolean = true, onClick: () -> Unit) {
    DropdownMenuItem(
        text = { Text(stringResource(label)) },
        enabled = enabled,
        onClick = {
            close()
            onClick()
        },
    )
}

/**
 * The open entry: its path, its field names with hidden values, and Show as stored. Values appear
 * only after an explicit action; the raw view replaces the fields until it is hidden.
 */
@Composable
internal fun EntryRoute(home: HomeState) {
    val entry = home.navigation.selected ?: return
    val storedText = home.storedText
    var nowSeconds by remember { mutableLongStateOf(System.currentTimeMillis() / 1000) }
    OtpExpiryEffect(home.revealed, home.retentionMillis, home::hide) { nowSeconds = it }
    BackHandler(enabled = storedText != null, onBack = home::hideStored)
    LazyColumn(Modifier.fillMaxSize()) {
        item(key = "breadcrumbs") {
            CatalogBreadcrumbs(
                entry.path,
                home.navigation::openFolder,
                Modifier.padding(horizontal = 4.dp),
            )
        }
        item(key = "field-count") { FieldCount(entry) }
        if (home.pendingProposals.any { it.entryId == entry.id }) {
            item(key = "pending") {
                Text(
                    stringResource(R.string.waiting_for_master),
                    modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp),
                    color = MaterialTheme.colorScheme.primary,
                )
            }
        }
        item(key = "message") { HomeMessage(home, Modifier.padding(horizontal = 16.dp)) }
        if (storedText != null) {
            item(key = "raw-text") { RawText(storedText, home::hideStored) }
        } else {
            items(entry.fields, key = { it }) { field ->
                val value = home.revealed[field]
                SecretFieldRow(
                    name = field,
                    value = value,
                    nowSeconds = nowSeconds,
                    busy = home.busy,
                    onToggleVisibility = {
                        if (value != null) home.hide(field)
                        else home.request(SecretAction.Reveal(field))
                    },
                    onCopy = { home.request(SecretAction.Copy(field)) },
                )
            }
            item(key = "show-as-stored") {
                ShowAsStoredRow(enabled = !home.busy) { home.request(SecretAction.ShowStored) }
            }
        }
    }
    EntryDialogs(home)
}

@Composable
private fun EntryDialogs(home: HomeState) {
    val activity = LocalActivity.current
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val request = home.unlockFlow.current
    if (request?.stage == UnlockStage.BIOMETRIC) {
        LaunchedEffect(request.id, request.stage) {
            val resumed = lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)
            home.startBiometricUnlock(request.id, activity.takeIf { resumed })
        }
    }
    if (request?.stage == UnlockStage.PASSPHRASE) {
        UnlockDialog(
            busy = home.busy,
            zeroRetention = home.retentionMillis == 0L,
            onUnlock = home::unlockWithPassphrase,
            onBiometricUnlock =
                activity?.takeIf { home.biometricEnabled }?.let { { home.retryBiometric() } },
            onDismiss = home::cancelUnlock,
        )
    }
    if (home.showBiometricSetup) {
        BiometricSetupDialog(
            onDismiss = { home.showBiometricSetup = false },
            onEnable = { passphrase ->
                if (activity != null) home.enableBiometric(activity, passphrase)
                else passphrase.fill(0)
            },
        )
    }
}

@Composable
private fun FieldCount(entry: CatalogEntry) {
    Text(
        pluralStringResource(R.plurals.entry_field_count, entry.fields.size, entry.fields.size),
        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp),
        style = MaterialTheme.typography.labelLarge,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
    )
}

@Composable
private fun RawText(text: String, onHide: () -> Unit) {
    Text(
        text,
        modifier = Modifier.fillMaxWidth().padding(16.dp),
        style = MaterialTheme.typography.bodyLarge.copy(fontFamily = FontFamily.Monospace),
    )
    TextButton(onClick = onHide, modifier = Modifier.padding(horizontal = 16.dp)) {
        Text(stringResource(R.string.hide))
    }
}

@Composable
private fun ShowAsStoredRow(enabled: Boolean, onClick: () -> Unit) {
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

/**
 * Updates the shown one-time codes every second. At a retention of `0`, an otp display ends when
 * its code expires.
 */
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
            delay(1000)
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
                if (value != null) EntryValue(value, nowSeconds) else HiddenValue()
            }
            FieldIcon(
                if (value != null) R.drawable.ic_visibility_off else R.drawable.ic_visibility,
                stringResource(
                    if (value != null) R.string.hide_field else R.string.reveal_field,
                    name,
                ),
                MaterialTheme.colorScheme.onSurfaceVariant,
                busy,
                onToggleVisibility,
            )
            FieldIcon(
                R.drawable.ic_content_copy,
                stringResource(R.string.copy_field, name),
                MaterialTheme.colorScheme.primary,
                busy,
                onCopy,
            )
        }
        HorizontalDivider(
            modifier = Modifier.padding(horizontal = 16.dp),
            thickness = 1.dp,
            color = MaterialTheme.colorScheme.outlineVariant,
        )
    }
}

@Composable
private fun FieldIcon(
    icon: Int,
    description: String,
    tint: Color,
    busy: Boolean,
    onClick: () -> Unit,
) {
    IconButton(onClick = onClick, enabled = !busy, modifier = Modifier.size(48.dp)) {
        Icon(
            painterResource(icon),
            contentDescription = description,
            modifier = Modifier.size(24.dp),
            tint = tint,
        )
    }
}

@Composable
private fun HiddenValue() {
    val description = stringResource(R.string.field_value_hidden)
    Text(
        "••••••••••••",
        style = MaterialTheme.typography.bodyLarge,
        color = MaterialTheme.colorScheme.onSurface,
        modifier = Modifier.semantics { contentDescription = description },
    )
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
    )
    if (code != null) {
        Text(
            stringResource(R.string.otp_seconds, code.secondsLeft),
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}

/** Asks for the SK passphrase, with biometrics only as an explicit retry when available. */
@Composable
private fun UnlockDialog(
    busy: Boolean,
    zeroRetention: Boolean,
    onUnlock: (ByteArray) -> Unit,
    onBiometricUnlock: (() -> Unit)?,
    onDismiss: () -> Unit,
) {
    var passphrase by remember { mutableStateOf("") }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(stringResource(R.string.unlock_title)) },
        text = {
            Column {
                PassphraseField(passphrase, { passphrase = it }, R.string.passphrase)
                if (zeroRetention) Text(stringResource(R.string.zero_retention_action))
            }
        },
        confirmButton = {
            Column {
                TextButton(
                    onClick = {
                        val bytes = passphrase.toByteArray()
                        passphrase = ""
                        onUnlock(bytes)
                    },
                    enabled = !busy,
                ) {
                    Text(stringResource(R.string.unlock))
                }
                if (onBiometricUnlock != null) {
                    TextButton(onClick = onBiometricUnlock, enabled = !busy) {
                        Text(stringResource(R.string.unlock_biometric))
                    }
                }
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) { Text(stringResource(R.string.cancel)) }
        },
    )
}

@Composable
private fun BiometricSetupDialog(onDismiss: () -> Unit, onEnable: (ByteArray) -> Unit) {
    var passphrase by remember { mutableStateOf("") }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(stringResource(R.string.enable_biometric)) },
        text = { PassphraseField(passphrase, { passphrase = it }, R.string.passphrase) },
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
            TextButton(onClick = onDismiss) { Text(stringResource(R.string.cancel)) }
        },
    )
}
