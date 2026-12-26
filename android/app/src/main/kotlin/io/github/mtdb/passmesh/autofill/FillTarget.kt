package io.github.mtdb.passmesh.autofill

import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.PackageManager.PackageInfoFlags
import android.content.pm.PackageManager.ResolveInfoFlags
import android.content.pm.Signature
import android.content.pm.SigningInfo
import androidx.core.net.toUri
import java.security.MessageDigest

/** Where a login is filled. */
internal sealed interface FillTarget {
    /**
     * An installed app. [signers] are the SHA-256 digests of its signing certificate and of those
     * it replaced, the current one last.
     */
    data class App(val packageName: String, val signers: List<String>) : FillTarget

    /** An HTTPS site in a trusted browser. */
    data class Site(val host: String) : FillTarget
}

/** Whether a link made for [linked] holds here. An app may have rotated its certificate since. */
internal fun FillTarget.matches(linked: FillTarget): Boolean =
    when (this) {
        is FillTarget.Site -> this == linked
        is FillTarget.App ->
            linked is FillTarget.App &&
                linked.packageName == packageName &&
                linked.signers.last() in signers
    }

/**
 * The browsers whose reported origin is trusted, with the SHA-256 digest of their signing
 * certificate. To add one, compare the certificate of a build from its publisher (`apksigner verify
 * --print-certs`) with Google's list of passkey browsers
 * (https://www.gstatic.com/gpm-passkeys-privileged-apps/apps.json), and check that it reports the
 * origin of each form without Android's compatibility mode.
 */
internal val trustedBrowsers =
    mapOf(
        "com.android.chrome" to "f0fd6c5b410f25cb25c3b53346c8972fae30f8ee7411df910480ad6b2d60db83",
        "com.brave.browser" to "9c2db70513515fdbfbbc585b3edf3d7123d4dc67c94ffd306361c1d79bbf18ac",
        "org.mozilla.firefox" to "a78b62a5165b4494b2fead9e76a280d22d937fee6251aece599446b2ea319b04",
    )

/** What Android says about an installed app. */
internal data class AppIdentity(
    val packageName: String,
    val signers: List<String>,
    val opensAnySite: Boolean,
)

/**
 * The target of a form in [app], or null when it cannot be told or trusted. Only a trusted browser
 * can name a site. A web page inside another app, and a browser that is not trusted, get nothing:
 * the user could not tell which site asks.
 */
internal fun fillTarget(app: AppIdentity, webHost: String?): FillTarget? {
    val trusted = trustedBrowsers[app.packageName]
    return when {
        app.signers.isEmpty() -> null
        trusted != null && trusted in app.signers -> webHost?.let(FillTarget::Site)
        trusted != null || webHost != null || app.opensAnySite -> null
        else -> FillTarget.App(app.packageName, app.signers)
    }
}

/** Identifies apps from the package manager, never from what their screens say. */
internal class TargetResolver(private val packages: PackageManager) {
    fun resolve(packageName: String, webHost: String?): FillTarget? =
        identity(packageName)?.let { fillTarget(it, webHost) }

    private fun identity(packageName: String): AppIdentity? {
        val flags = PackageInfoFlags.of(PackageManager.GET_SIGNING_CERTIFICATES.toLong())
        val signing =
            try {
                packages.getPackageInfo(packageName, flags).signingInfo
            } catch (_: PackageManager.NameNotFoundException) {
                null
            }
        return signing?.let { AppIdentity(packageName, signers(it), opensAnySite(packageName)) }
    }

    /** Apps with several signers have no history, so they are known by all of them together. */
    private fun signers(signing: SigningInfo): List<String> =
        if (signing.hasMultipleSigners())
            listOf(signing.apkContentsSigners.map(::digest).sorted().joinToString("+"))
        else signing.signingCertificateHistory.orEmpty().map(::digest)

    private fun opensAnySite(packageName: String): Boolean {
        val intent =
            Intent(Intent.ACTION_VIEW, "https://passmesh.invalid/".toUri())
                .addCategory(Intent.CATEGORY_BROWSABLE)
                .setPackage(packageName)
        val flags = ResolveInfoFlags.of(PackageManager.MATCH_ALL.toLong())
        return packages.queryIntentActivities(intent, flags).isNotEmpty()
    }

    private fun digest(signature: Signature): String =
        MessageDigest.getInstance("SHA-256").digest(signature.toByteArray()).joinToString("") {
            "%02x".format(it)
        }
}
