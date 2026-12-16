package io.github.mtdb.passmesh.ui

import java.util.concurrent.atomic.AtomicLong

/** Invalidates results from blocking native work when the active secret session changes. */
internal class OperationEpoch {
    private val current = AtomicLong()

    fun capture(): Long = current.get()

    fun invalidate() {
        current.incrementAndGet()
    }

    fun isCurrent(token: Long): Boolean = current.get() == token
}

internal fun <T> deliverIfCurrent(
    epoch: OperationEpoch,
    token: Long,
    additionalCheck: () -> Boolean,
    value: T,
    deliver: (T) -> Unit,
    discard: (T) -> Unit,
): Boolean {
    if (epoch.isCurrent(token) && additionalCheck()) {
        deliver(value)
        return true
    }
    discard(value)
    return false
}
