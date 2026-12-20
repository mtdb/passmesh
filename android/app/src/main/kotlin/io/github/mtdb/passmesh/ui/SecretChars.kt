package io.github.mtdb.passmesh.ui

/**
 * Mutable editor storage. Compose creates short-lived Strings for display, but this buffer is
 * cleared.
 */
internal class SecretChars(initial: CharArray = charArrayOf()) {
    private var chars = initial.clone()

    fun display(): String = String(chars)

    fun replace(value: String) {
        clear()
        chars = value.toCharArray()
    }

    fun copy(): CharArray = chars.clone()

    fun clear() {
        chars.fill('\u0000')
        chars = charArrayOf()
    }
}

internal fun writerCanPropose(access: String): Boolean = access == "write"
