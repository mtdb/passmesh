package io.github.mtdb.passmesh.ui

import android.content.Context
import android.content.Intent
import android.os.Build
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Tab
import androidx.compose.material3.TabRow
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import io.github.mtdb.passmesh.R
import io.github.mtdb.passmesh.core.ConfirmedHost
import io.github.mtdb.passmesh.core.JoinCandidate
import java.util.UUID

private const val SHORT_REQUEST_LENGTH = 48

internal fun enrollmentCommand(request: String): String = "passmesh device add $request"

/** The device name, access group and SK passphrase of a new enrollment. */
@Composable
internal fun EnrollmentForm(busy: Boolean, onEnroll: (String, String, String, ByteArray) -> Unit) {
    val defaultName = Build.MODEL.orEmpty().ifBlank { stringResource(R.string.default_device_name) }
    var name by remember { mutableStateOf(defaultName) }
    var group by remember { mutableStateOf("device-${UUID.randomUUID().toString().take(8)}") }
    var passphrase by remember { mutableStateOf("") }
    var confirmation by remember { mutableStateOf("") }
    var access by remember { mutableStateOf("read") }
    Text(stringResource(R.string.join_intro))
    OutlinedTextField(
        name,
        { name = it },
        label = { Text(stringResource(R.string.device_name)) },
        modifier = Modifier.fillMaxWidth(),
    )
    AccessChoice(access) { access = it }
    OutlinedTextField(
        group,
        { group = it },
        label = { Text(stringResource(R.string.access_group)) },
        supportingText = { Text(stringResource(R.string.access_group_help)) },
        modifier = Modifier.fillMaxWidth(),
    )
    PassphraseField(passphrase, { passphrase = it }, R.string.passphrase)
    PassphraseField(confirmation, { confirmation = it }, R.string.confirm_passphrase)
    Button(
        onClick = {
            val bytes = passphrase.toByteArray()
            passphrase = ""
            confirmation = ""
            onEnroll(name.ifBlank { defaultName }, group, access, bytes)
        },
        enabled =
            !busy && group.isNotBlank() && passphrase.isNotEmpty() && passphrase == confirmation,
    ) {
        Text(stringResource(R.string.create_request))
    }
}

/** A labelled radio group for the requested access level; each whole row is the touch target. */
@Composable
private fun AccessChoice(access: String, onAccess: (String) -> Unit) {
    Column(Modifier.fillMaxWidth().selectableGroup()) {
        Text(
            stringResource(R.string.device_access),
            style = MaterialTheme.typography.titleSmall,
            modifier = Modifier.semantics { heading() },
        )
        AccessOption(access == "read", R.string.read_only, R.string.read_only_consequence) {
            onAccess("read")
        }
        AccessOption(access == "write", R.string.read_write, R.string.write_access_consequence) {
            onAccess("write")
        }
    }
}

@Composable
private fun AccessOption(selected: Boolean, label: Int, description: Int, onSelect: () -> Unit) {
    Row(
        Modifier.fillMaxWidth()
            .heightIn(min = 56.dp)
            .selectable(selected = selected, onClick = onSelect, role = Role.RadioButton)
            .padding(vertical = 8.dp),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        RadioButton(selected = selected, onClick = null)
        Column {
            Text(stringResource(label), style = MaterialTheme.typography.bodyLarge)
            Text(
                stringResource(description),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
}

@Composable
internal fun PassphraseField(value: String, onValue: (String) -> Unit, label: Int) {
    OutlinedTextField(
        value,
        onValue,
        label = { Text(stringResource(label)) },
        modifier = Modifier.fillMaxWidth(),
        visualTransformation = PasswordVisualTransformation(),
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
    )
}

/** The request for the master, then the join code that answers it, scanned or typed by hand. */
@Composable
internal fun PendingRoute(home: HomeState) {
    var candidate by remember { mutableStateOf<JoinCandidate?>(null) }
    var manual by remember { mutableStateOf(false) }
    var joinCode by remember { mutableStateOf("") }
    var address by remember { mutableStateOf("") }
    var host by remember { mutableStateOf<ConfirmedHost?>(null) }
    var masterFingerprint by remember { mutableStateOf("") }
    candidate?.let {
        CandidateReview(it, home.busy, onBack = { candidate = null }, onJoin = home::join)
        return
    }
    EnrollmentRequest(home.request.orEmpty(), home.requestCode.orEmpty())
    NewEnrollmentButton(home)
    Text(stringResource(R.string.join_vault_step), style = MaterialTheme.typography.titleMedium)
    Text(stringResource(R.string.join_vault_instructions))
    TabRow(selectedTabIndex = if (manual) 1 else 0) {
        Tab(
            selected = !manual,
            onClick = { manual = false },
            text = { Text(stringResource(R.string.join_code_tab)) },
        )
        Tab(
            selected = manual,
            onClick = { manual = true },
            text = { Text(stringResource(R.string.manual_tab)) },
        )
    }
    if (!manual) {
        JoinCodeInput(joinCode, { joinCode = it }, home.busy, R.string.review_join_code) { code ->
            home.readJoinCode(code) { if (joinCode == code) candidate = it }
        }
        return
    }
    HostCheck(
        address,
        {
            address = it
            host = null
        },
        host,
        home.busy,
    ) { checked ->
        home.probeHost(checked) { if (address == checked) host = it }
    }
    OutlinedTextField(
        masterFingerprint,
        { masterFingerprint = it },
        label = { Text(stringResource(R.string.master_fingerprint)) },
        modifier = Modifier.fillMaxWidth(),
    )
    Button(
        onClick = {
            val checkedHost = host ?: return@Button
            val fingerprint = masterFingerprint
            home.manualJoinCode(checkedHost.address, fingerprint, checkedHost) {
                if (host === checkedHost && masterFingerprint == fingerprint) candidate = it
            }
        },
        enabled = host != null && !home.busy,
    ) {
        Text(stringResource(R.string.review_repository))
    }
}

/** The command to paste on the master and the request code to compare. */
@Composable
private fun EnrollmentRequest(request: String, requestCode: String) {
    val context = LocalContext.current
    var showFull by remember { mutableStateOf(false) }
    Text(stringResource(R.string.approve_device), style = MaterialTheme.typography.titleMedium)
    Text(stringResource(R.string.approval_instructions))
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Button(onClick = { copyRequest(context, request) }) {
            Text(stringResource(R.string.copy_command))
        }
        TextButton(onClick = { shareRequest(context, request) }) {
            Text(stringResource(R.string.share_command))
        }
    }
    Text(stringResource(R.string.compare_codes), style = MaterialTheme.typography.titleMedium)
    Text(stringResource(R.string.compare_codes_instructions))
    Text(requestCode, style = MaterialTheme.typography.titleMedium)
    Text(stringResource(R.string.codes_do_not_match))
    val long = request.length > SHORT_REQUEST_LENGTH
    Text(
        if (showFull || !long) request else request.take(SHORT_REQUEST_LENGTH) + "…",
        style = MaterialTheme.typography.bodySmall,
    )
    if (long) {
        TextButton(onClick = { showFull = !showFull }) {
            Text(stringResource(if (showFull) R.string.hide_request else R.string.show_request))
        }
    }
}

@Composable
private fun CandidateReview(
    candidate: JoinCandidate,
    busy: Boolean,
    onBack: () -> Unit,
    onJoin: (JoinCandidate) -> Unit,
) {
    BackHandler(enabled = !busy, onBack = onBack)
    TextButton(onClick = onBack, enabled = !busy) { Text(stringResource(R.string.edit_join_code)) }
    Text(stringResource(R.string.review_join_title), style = MaterialTheme.typography.titleLarge)
    Text(stringResource(R.string.review_join_instructions))
    CandidateDetails(candidate)
    Button(onClick = { onJoin(candidate) }, enabled = !busy) {
        Text(stringResource(R.string.confirm_join))
    }
}

private fun copyRequest(context: Context, request: String) {
    ClipboardExpiry.copy(context, enrollmentCommand(request), sensitive = false)
}

private fun shareRequest(context: Context, request: String) {
    context.startActivity(
        Intent.createChooser(
            Intent(Intent.ACTION_SEND)
                .setType("text/plain")
                .putExtra(Intent.EXTRA_TEXT, enrollmentCommand(request)),
            context.getString(R.string.share_command),
        )
    )
}
