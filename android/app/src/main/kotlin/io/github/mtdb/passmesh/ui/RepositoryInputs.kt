package io.github.mtdb.passmesh.ui

import androidx.annotation.StringRes
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Tab
import androidx.compose.material3.TabRow
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import io.github.mtdb.passmesh.R
import io.github.mtdb.passmesh.core.ConfirmedHost
import io.github.mtdb.passmesh.core.JoinCandidate

// The inputs for a repository, shared by enrollment and by moving to a new repository.

/** The choice between a join code and a repository address typed by hand. */
@Composable
internal fun RepositoryInputTabs(manual: Boolean, onManual: (Boolean) -> Unit) {
    TabRow(selectedTabIndex = if (manual) 1 else 0) {
        Tab(
            selected = !manual,
            onClick = { onManual(false) },
            text = { Text(stringResource(R.string.join_code_tab)) },
        )
        Tab(
            selected = manual,
            onClick = { onManual(true) },
            text = { Text(stringResource(R.string.manual_tab)) },
        )
    }
}

/** A join code, typed or scanned, and a button that reads it. */
@Composable
internal fun JoinCodeInput(
    code: String,
    onCode: (String) -> Unit,
    busy: Boolean,
    @StringRes reviewLabel: Int,
    onReview: (String) -> Unit,
) {
    var scanning by remember { mutableStateOf(false) }
    Button(onClick = { scanning = !scanning }) {
        Text(stringResource(if (scanning) R.string.hide_scanner else R.string.scan_code))
    }
    if (scanning) {
        QrScanner(
            onCode = {
                onCode(it)
                scanning = false
            },
            onDismiss = { scanning = false },
        )
    }
    OutlinedTextField(
        code,
        onCode,
        label = { Text(stringResource(R.string.join_code)) },
        modifier = Modifier.fillMaxWidth(),
        minLines = 3,
        maxLines = 3,
    )
    Button(onClick = { onReview(code) }, enabled = code.isNotBlank() && !busy) {
        Text(stringResource(reviewLabel))
    }
}

/** A repository address typed by hand, and its host key's fingerprint once checked. */
@Composable
internal fun HostCheck(
    address: String,
    onAddress: (String) -> Unit,
    host: ConfirmedHost?,
    busy: Boolean,
    onCheck: (String) -> Unit,
) {
    OutlinedTextField(
        address,
        onAddress,
        label = { Text(stringResource(R.string.repository_address)) },
        modifier = Modifier.fillMaxWidth(),
    )
    Button(onClick = { onCheck(address) }, enabled = address.isNotBlank() && !busy) {
        Text(stringResource(R.string.check_host))
    }
    host?.let { Text(stringResource(R.string.host_fingerprint, it.fingerprint)) }
}

/** What a join code pins: the repository, the master fingerprint and the host keys. */
@Composable
internal fun CandidateDetails(candidate: JoinCandidate) {
    Card {
        Column(
            Modifier.fillMaxWidth().padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text(stringResource(R.string.repository_preview, candidate.address))
            Text(stringResource(R.string.master_preview, groupsOfFour(candidate.master)))
            Text(stringResource(R.string.host_keys_preview, candidate.hostFingerprints))
        }
    }
}

/** Shows a fingerprint in groups of four characters. */
internal fun groupsOfFour(fingerprint: String): String = fingerprint.chunked(4).joinToString(" ")
