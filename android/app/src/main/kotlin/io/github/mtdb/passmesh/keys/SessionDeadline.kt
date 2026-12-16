package io.github.mtdb.passmesh.keys

/** Tracks the lifetime of an unlock using a monotonic clock supplied by the caller. */
class SessionDeadline(private val nowMillis: () -> Long) {
    private var unlockedAt: Long? = null
    private var deadline: Long = 0

    fun unlock(timeoutMillis: Long) {
        require(timeoutMillis >= 0)
        val now = nowMillis()
        unlockedAt = now
        deadline = addSaturated(now, timeoutMillis)
    }

    /** Shortening a timeout applies from the original unlock; lengthening never extends it. */
    fun tighten(timeoutMillis: Long) {
        require(timeoutMillis >= 0)
        val start = unlockedAt ?: return
        deadline = minOf(deadline, addSaturated(start, timeoutMillis))
    }

    fun isValid(): Boolean {
        if (unlockedAt == null) return false
        if (nowMillis() >= deadline) {
            lock()
            return false
        }
        return true
    }

    fun lock() {
        unlockedAt = null
        deadline = 0
    }

    private fun addSaturated(start: Long, duration: Long): Long =
        if (start > Long.MAX_VALUE - duration) Long.MAX_VALUE else start + duration
}
