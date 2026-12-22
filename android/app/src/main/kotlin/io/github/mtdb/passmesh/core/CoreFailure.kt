package io.github.mtdb.passmesh.core

/** Stable categories for UI messages; native error text must never leave core. */
enum class CoreFailure {
    INVALID,
    NOT_JOINED,
    DEPLOY_KEY_REFUSED,
    NOT_APPROVED,
    REVOKED,
    CONNECTION,
    HOST_KEY,
    OTHER_MASTER,
    VERIFICATION,
    OFFLINE,
    PASSPHRASE,
    UNSUPPORTED,
    NOT_FOUND,
    STORED_FORMAT,
    PENDING_CHANGE,
    UNDELIVERED,
    NOT_SENT,
    UNKNOWN,
}

internal fun classifyFailure(message: String?): CoreFailure =
    when (message?.substringBefore(": ")) {
        "invalid" -> CoreFailure.INVALID
        "not-joined" -> CoreFailure.NOT_JOINED
        "refused" -> CoreFailure.DEPLOY_KEY_REFUSED
        "not-approved" -> CoreFailure.NOT_APPROVED
        "revoked" -> CoreFailure.REVOKED
        "connect" -> CoreFailure.CONNECTION
        "host-key" -> CoreFailure.HOST_KEY
        "master" -> CoreFailure.OTHER_MASTER
        "verify" -> CoreFailure.VERIFICATION
        "offline" -> CoreFailure.OFFLINE
        "passphrase" -> CoreFailure.PASSPHRASE
        "unsupported" -> CoreFailure.UNSUPPORTED
        "not-found" -> CoreFailure.NOT_FOUND
        "pending" -> CoreFailure.PENDING_CHANGE
        "undelivered" -> CoreFailure.UNDELIVERED
        "not-sent" -> CoreFailure.NOT_SENT
        else -> CoreFailure.UNKNOWN
    }

/** Contains no native message or cause, so errors remain safe to present. */
class CoreException(val failure: CoreFailure) : Exception()

internal inline fun <T> coreCall(block: () -> T): T =
    try {
        block()
    } catch (error: CoreException) {
        throw error
    } catch (error: Exception) {
        throw CoreException(classifyFailure(error.message))
    }
