package io.github.mtdb.passmesh.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Button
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
import io.github.mtdb.passmesh.core.DeviceStatus
import io.github.mtdb.passmesh.core.JoinCandidate

/**
 * The repository in use, and moving to a new one: from `passmesh device code`, or by an address
 * whose host key is confirmed.
 */
@Composable
internal fun RepositorySettings(home: HomeState, status: DeviceStatus?) {
    var manual by remember { mutableStateOf(false) }
    InfoRow(R.string.repository_address, status?.address.orEmpty())
    SettingsSection(R.string.move_repository)
    Column(
        Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Text(stringResource(R.string.move_repository_help))
        RepositoryInputTabs(manual) { manual = it }
        if (manual) ManualMove(home) else CodeMove(home)
    }
}

@Composable
private fun ManualMove(home: HomeState) {
    var address by remember { mutableStateOf("") }
    var host by remember { mutableStateOf<ConfirmedHost?>(null) }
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
    host?.let { checked ->
        Button(onClick = { home.moveManual(checked) }, enabled = !home.busy) {
            Text(stringResource(R.string.move_and_sync))
        }
    }
}

@Composable
private fun CodeMove(home: HomeState) {
    var code by remember { mutableStateOf("") }
    var candidate by remember { mutableStateOf<JoinCandidate?>(null) }
    JoinCodeInput(
        code,
        {
            code = it
            candidate = null
        },
        home.busy,
        R.string.review_repository,
    ) { submitted ->
        home.readJoinCode(submitted) { if (code == submitted) candidate = it }
    }
    candidate?.let {
        CandidateDetails(it)
        Button(onClick = { home.moveCode(it) }, enabled = !home.busy) {
            Text(stringResource(R.string.confirm_move))
        }
    }
}
