package io.github.mtdb.passmesh.ui

import android.content.Context
import android.hardware.biometrics.BiometricManager
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.RadioButton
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
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleResumeEffect
import io.github.mtdb.passmesh.R

/** How long SK stays unlocked, and unlocking it with a biometric. */
@Composable
internal fun SecuritySettings(home: HomeState) {
    var choosing by remember { mutableStateOf(false) }
    val retention =
        retentionOptions.firstOrNull { it.first == home.retentionMillis }?.second
            ?: R.string.retention_five_minutes
    SettingsSection(R.string.settings_security)
    SettingsRow(R.string.retention, stringResource(retention), enabled = !home.busy) {
        choosing = true
    }
    BiometricSwitch(home)
    if (choosing) {
        RetentionDialog(
            selected = home.retentionMillis,
            onSelect = {
                choosing = false
                home.changeRetention(it)
            },
            onDismiss = { choosing = false },
        )
    }
}

/** Turning it on asks for the passphrase, and then for the biometric, before the switch moves. */
@Composable
private fun BiometricSwitch(home: HomeState) {
    val context = LocalContext.current
    var available by remember { mutableStateOf(hasStrongBiometric(context)) }
    // The user can add a fingerprint in Android's settings and come back.
    LifecycleResumeEffect(context) {
        available = hasStrongBiometric(context)
        onPauseOrDispose {}
    }
    SettingsSwitch(
        R.string.biometric_unlock,
        if (available || home.biometricEnabled) R.string.biometric_detail
        else R.string.biometric_unavailable,
        checked = home.biometricEnabled,
        enabled = !home.busy && (available || home.biometricEnabled),
    ) { enable ->
        if (enable) home.showBiometricSetup = true else home.disableBiometric()
    }
}

private fun hasStrongBiometric(context: Context): Boolean =
    context
        .getSystemService(BiometricManager::class.java)
        .canAuthenticate(BiometricManager.Authenticators.BIOMETRIC_STRONG) ==
        BiometricManager.BIOMETRIC_SUCCESS

@Composable
private fun RetentionDialog(selected: Long, onSelect: (Long) -> Unit, onDismiss: () -> Unit) {
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(stringResource(R.string.retention)) },
        text = {
            Column(Modifier.selectableGroup()) {
                retentionOptions.forEach { (duration, label) ->
                    RetentionOption(label, duration == selected) { onSelect(duration) }
                }
            }
        },
        confirmButton = {
            TextButton(onClick = onDismiss) { Text(stringResource(R.string.cancel)) }
        },
    )
}

@Composable
private fun RetentionOption(label: Int, selected: Boolean, onSelect: () -> Unit) {
    Row(
        Modifier.fillMaxWidth()
            .heightIn(min = 48.dp)
            .selectable(selected = selected, onClick = onSelect, role = Role.RadioButton),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        RadioButton(selected = selected, onClick = null)
        Text(stringResource(label))
    }
}
