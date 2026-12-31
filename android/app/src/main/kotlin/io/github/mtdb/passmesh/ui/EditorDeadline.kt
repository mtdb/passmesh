package io.github.mtdb.passmesh.ui

/** Limits how long a backgrounded editor can remain in memory. */
internal class EditorDeadline(private val now: () -> Long) {
    private var deadline: Long? = null

    fun start() {
        deadline = now() + 30_000L
    }

    fun remainingMillis(): Long = deadline?.let { (it - now()).coerceAtLeast(0L) } ?: 0L

    fun clear() {
        deadline = null
    }
}
