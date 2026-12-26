package io.github.mtdb.passmesh.ui

import androidx.compose.runtime.Composable
import androidx.compose.ui.res.stringResource
import io.github.mtdb.passmesh.R
import io.github.mtdb.passmesh.core.DeviceStatus

/** Who this phone is to the master. The user compares or copies these values on the master. */
@Composable
internal fun DeviceDetails(home: HomeState, status: DeviceStatus) {
    InfoRow(R.string.device_name, status.name)
    // Devices enrolled by an older version may have no group.
    if (status.group.isNotEmpty()) {
        InfoRow(R.string.access_group, status.group, R.string.access_group_detail)
    }
    // The access level is read from the catalog.
    if (home.index != null) {
        InfoRow(
            R.string.device_access,
            stringResource(accessLabel(home.accessLevel)),
            if (writerCanPropose(home.accessLevel)) R.string.write_access_consequence
            else R.string.read_only_consequence,
        )
    }
    IdentifierRow(R.string.device_id, status.id, R.string.copy_device_id)
    IdentifierRow(
        R.string.master_fingerprint,
        status.master,
        R.string.copy_master_fingerprint,
        shown = groupsOfFour(status.master),
    )
    InfoRow(R.string.vault_generation, status.generation.toString(), R.string.generation_help)
}
