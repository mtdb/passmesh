package io.github.mtdb.passmesh.ui

import io.github.mtdb.passmesh.R
import io.github.mtdb.passmesh.core.CoreException
import io.github.mtdb.passmesh.core.CoreFailure

/** The message for a failure. Native error text never reaches the screen. */
internal fun failureMessage(error: Throwable): Int =
    when ((error as? CoreException)?.failure) {
        CoreFailure.PASSPHRASE -> R.string.error_passphrase
        CoreFailure.DEPLOY_KEY_REFUSED -> R.string.error_refused
        CoreFailure.NOT_APPROVED -> R.string.error_not_approved
        CoreFailure.REVOKED -> R.string.error_revoked
        CoreFailure.HOST_KEY -> R.string.error_host_key
        CoreFailure.OTHER_MASTER -> R.string.error_master
        CoreFailure.VERIFICATION -> R.string.error_verification
        CoreFailure.OFFLINE -> R.string.error_offline
        CoreFailure.UNSUPPORTED -> R.string.error_unsupported
        CoreFailure.CONNECTION -> R.string.error_connection
        CoreFailure.STORED_FORMAT -> R.string.error_stored_format
        CoreFailure.PENDING_CHANGE -> R.string.error_pending_change
        CoreFailure.UNDELIVERED -> R.string.error_undelivered
        CoreFailure.NOT_SENT -> R.string.error_not_sent
        else -> R.string.error_generic
    }
