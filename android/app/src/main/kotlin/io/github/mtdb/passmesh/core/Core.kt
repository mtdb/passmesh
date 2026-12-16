package io.github.mtdb.passmesh.core

import io.github.mtdb.passmesh.go.mobile.Mobile

/** The current code of an otp field and how long it stays valid. */
data class OneTimeCode(val code: String, val secondsLeft: Long)

/** The only entry point to the Go reader core (`mobile` in the repository). */
object Core {
    fun currentCode(value: ByteArray, nowSeconds: Long): OneTimeCode = coreCall {
        Mobile.currentCode(value, nowSeconds).let { OneTimeCode(it.code, it.secondsLeft) }
    }
}
