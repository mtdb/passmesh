package io.github.mtdb.passmesh.ui

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.FloatingActionButton
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import io.github.mtdb.passmesh.R
import kotlinx.coroutines.delay

/** The app's single screen. [HomeState.route] decides what it shows. */
@Composable
fun HomeScreen() {
    val context = LocalContext.current
    val home = remember { HomeState(context) }
    HomeLifecycle(home)
    val route = home.route
    Scaffold(
        topBar = {
            when (route) {
                HomeRoute.CATALOG -> CatalogTopBar(home)
                HomeRoute.ENTRY -> EntryTopBar(home)
                HomeRoute.UNAPPLIED -> UnappliedTopBar(home)
                HomeRoute.SETTINGS -> SettingsTopBar(home)
                else -> Unit
            }
        },
        floatingActionButton = {
            if (route == HomeRoute.CATALOG && writerCanPropose(home.accessLevel) && !home.busy) {
                NewEntryButton(home::startCreate)
            }
        },
    ) { padding ->
        Column(Modifier.fillMaxSize().padding(padding).consumeWindowInsets(padding).imePadding()) {
            if (home.busy) BusyIndicator()
            // Composed before the screens, so their own back handlers, such as closing a
            // scanner or the raw view, run first.
            BackHandler(enabled = home.navigation.canGoBack, onBack = home.navigation::back)
            when (route) {
                HomeRoute.LOADING -> Unit
                HomeRoute.ENROLL ->
                    FormLayout(home) {
                        if (home.deviceDamaged) NewEnrollmentButton(home)
                        else EnrollmentForm(home.busy, onEnroll = home::enroll)
                    }
                HomeRoute.PENDING -> FormLayout(home) { PendingRoute(home) }
                HomeRoute.SYNC_REQUIRED -> FormLayout(home) { SyncRequiredScreen(home) }
                HomeRoute.SETTINGS -> SettingsRoute(home)
                HomeRoute.CATALOG -> CatalogRoute(home)
                HomeRoute.ENTRY -> EntryRoute(home)
                HomeRoute.UNAPPLIED -> UnappliedRoute(home)
            }
            ReenrollDialog(home)
        }
    }
    EntryEditor(home)
    SecretDialogs(home)
}

/** The writer's New entry action, a floating button at the catalog's bottom end. */
@Composable
private fun NewEntryButton(onClick: () -> Unit) {
    FloatingActionButton(onClick = onClick) {
        Icon(painterResource(R.drawable.ic_add), stringResource(R.string.new_entry))
    }
}

/** SK is locked when the app stops and when the screen leaves; it also expires on its own. */
@Composable
internal fun HomeLifecycle(home: HomeState) {
    val lifecycleOwner = LocalLifecycleOwner.current
    val context = LocalContext.current
    DisposableEffect(home) { onDispose(home::lock) }
    DisposableEffect(home, context) {
        val screenOff =
            object : BroadcastReceiver() {
                override fun onReceive(context: Context, intent: Intent) {
                    if (intent.action == Intent.ACTION_SCREEN_OFF) home.lock()
                }
            }
        ContextCompat.registerReceiver(
            context,
            screenOff,
            IntentFilter(Intent.ACTION_SCREEN_OFF),
            ContextCompat.RECEIVER_NOT_EXPORTED,
        )
        onDispose { context.unregisterReceiver(screenOff) }
    }
    DisposableEffect(home, lifecycleOwner) {
        val observer = LifecycleEventObserver { _, event ->
            when (event) {
                Lifecycle.Event.ON_STOP -> home.background()
                Lifecycle.Event.ON_START -> home.foreground()
                else -> Unit
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }
    LaunchedEffect(home) { home.initialize() }
    // Waits once for the deadline. A shorter retention restarts the wait; the check repeats in
    // case the wait ran short of the deadline's clock.
    LaunchedEffect(home.unlocked, home.retentionMillis) {
        while (home.unlocked != null) {
            val remaining = home.session.remainingMillis()
            if (remaining == 0L) {
                home.lock()
                break
            }
            delay(remaining)
        }
    }
}

@Composable
internal fun BusyIndicator() {
    val description = stringResource(R.string.operation_in_progress)
    LinearProgressIndicator(Modifier.fillMaxWidth().semantics { contentDescription = description })
}

/** Enrollment and the first sync: a scrolling column under the app's name. */
@Composable
private fun FormLayout(home: HomeState, content: @Composable ColumnScope.() -> Unit) {
    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(20.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        PassmeshName(MaterialTheme.typography.headlineMedium)
        HomeMessage(home)
        content()
    }
}

@Composable
internal fun HomeMessage(home: HomeState, modifier: Modifier = Modifier) {
    val message = home.message ?: return
    Column(modifier) {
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
            NewEnrollmentButton(home)
        }
    }
}

@Composable
private fun SyncRequiredScreen(home: HomeState) {
    Text(stringResource(R.string.cache_missing))
    Button(onClick = home::sync, enabled = !home.busy) { Text(stringResource(R.string.sync)) }
    TextButton(
        onClick = { home.navigation.settings = SettingsPage.MAIN },
        enabled = !home.busy,
    ) {
        Text(stringResource(R.string.settings))
    }
    NewEnrollmentButton(home)
}

@Composable
internal fun NewEnrollmentButton(home: HomeState) {
    TextButton(onClick = { home.showReenrollConfirmation = true }, enabled = !home.busy) {
        Text(stringResource(R.string.new_enrollment))
    }
}

@Composable
private fun CatalogTopBar(home: HomeState) {
    val navigation = home.navigation
    CatalogTopAppBar(
        folder = navigation.currentFolder,
        busy = home.busy,
        unlocked = home.unlocked != null,
        onUp = navigation::up,
        onSync = home::sync,
        onLock = home::lock,
        onSettings = { navigation.settings = SettingsPage.MAIN },
        onUnapplied =
            { navigation.showUnapplied = true }.takeIf {
                unappliedChanges(home.pendingChanges).isNotEmpty()
            },
    )
}

// The list and search bar span the full width. During a sync the catalog is being replaced, so
// it is hidden and no entry can be opened.
@Composable
private fun CatalogRoute(home: HomeState) {
    val index = home.index ?: return
    val navigation = home.navigation
    HomeMessage(home, Modifier.padding(horizontal = 16.dp))
    if (home.busy) return
    UnappliedNotice(home, Modifier.padding(horizontal = 8.dp))
    CatalogScreen(
        index = index,
        folder = navigation.currentFolder,
        query = navigation.query,
        onQuery = { navigation.query = it },
        onFolder = { navigation.currentFolder = it },
        onEntry = { navigation.selected = it },
        writeAccess = writerCanPropose(home.accessLevel),
        pending = home.pendingChanges,
        accessGroup = home.accessGroup,
        downloaded = home.downloaded,
        onCheckDownloaded = home::checkDownloaded,
    )
}

@Composable
private fun ReenrollDialog(home: HomeState) {
    if (!home.showReenrollConfirmation) return
    AlertDialog(
        onDismissRequest = { home.showReenrollConfirmation = false },
        title = { Text(stringResource(R.string.new_enrollment)) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Text(stringResource(R.string.reenroll_warning))
                val count = home.pendingChanges.size
                if (count > 0) {
                    Text(pluralStringResource(R.plurals.reenroll_changes_warning, count, count))
                }
            }
        },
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
