package io.github.mtdb.passmesh.ui

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState

/** Remembers a value and reports whether a later one differs from the last one seen. */
internal class ChangeTracker<T>(private var last: T) {
    fun changed(value: T): Boolean {
        if (value == last) return false
        last = value
        return true
    }
}

/**
 * Runs [onChange] when [value] changes after this composable entered the composition. Unlike
 * `LaunchedEffect(value)`, it does not run for the value the composable started with, so a dialog
 * that clears itself when the lock changes does not clear itself as soon as it opens.
 */
@Composable
internal fun <T> OnChange(value: T, onChange: (T) -> Unit) {
    val tracker = remember { ChangeTracker(value) }
    val callback = rememberUpdatedState(onChange)
    LaunchedEffect(value) { if (tracker.changed(value)) callback.value(value) }
}
