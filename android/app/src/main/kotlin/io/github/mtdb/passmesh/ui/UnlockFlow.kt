package io.github.mtdb.passmesh.ui

import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue

/** How the current SK unlock request is being authorized. */
internal enum class UnlockStage {
    /** Waiting for the UI to open the system biometric prompt automatically. */
    BIOMETRIC,

    /** The biometric prompt or its cipher preparation is active. */
    ACTIVE,

    /** Waiting for the passphrase form, as the fallback or after an explicit retry. */
    PASSPHRASE,
}

internal data class UnlockRequest(
    val id: Long,
    val action: SecretAction,
    val stage: UnlockStage,
)

/**
 * The single action waiting for SK. A new request starts with biometrics when they are enabled and
 * opens one automatically at most once; fallback and retries are explicit transitions.
 */
@Stable
internal class UnlockFlow {
    var current by mutableStateOf<UnlockRequest?>(null)
        private set

    private var nextId = 0L

    /** Starts a request unless one is already waiting. */
    fun start(action: SecretAction, biometricEnabled: Boolean) {
        if (current != null) return
        val stage = if (biometricEnabled) UnlockStage.BIOMETRIC else UnlockStage.PASSPHRASE
        current = UnlockRequest(nextId++, action, stage)
    }

    /** Claims the automatic biometric launch for [id], so recomposition cannot launch it twice. */
    fun beginBiometric(id: Long): UnlockRequest? {
        val request = current
        if (request?.id != id || request.stage != UnlockStage.BIOMETRIC) return null
        return request.copy(stage = UnlockStage.ACTIVE).also { current = it }
    }

    /** Keeps the same request but asks for the passphrase instead of biometrics. */
    fun fallBackToPassphrase(id: Long): Boolean {
        val request = current
        if (request?.id != id || request.stage != UnlockStage.ACTIVE) return false
        current = request.copy(stage = UnlockStage.PASSPHRASE)
        return true
    }

    /** Lets the user explicitly try biometrics again from the passphrase form. */
    fun retryBiometric(): Boolean {
        val request = current ?: return false
        if (request.stage != UnlockStage.PASSPHRASE) return false
        current = request.copy(stage = UnlockStage.BIOMETRIC)
        return true
    }

    /** Ends a waiting passphrase request, or returns null when the passphrase form is not open. */
    fun takePassphrase(): UnlockRequest? {
        val request = current ?: return null
        if (request.stage != UnlockStage.PASSPHRASE) return null
        current = null
        return request
    }

    /** Ends the active biometric request after authentication, before its action runs. */
    fun completeBiometric(id: Long): UnlockRequest? {
        val request = current
        if (request?.id != id || request.stage != UnlockStage.ACTIVE) return null
        current = null
        return request
    }

    /** Ends the active biometric request when the user cancels the system prompt. */
    fun cancelBiometric(id: Long): Boolean {
        if (!isActive(id)) return false
        current = null
        return true
    }

    fun isActive(id: Long): Boolean {
        val request = current
        return request?.id == id && request.stage == UnlockStage.ACTIVE
    }

    /** Cancels whatever was waiting, forgets its text and returns it. */
    fun clear(): UnlockRequest? {
        val request = current
        current = null
        request?.action?.forget()
        return request
    }
}
