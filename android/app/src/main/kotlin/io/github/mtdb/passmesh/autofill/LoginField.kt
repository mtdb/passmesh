// The hint and keyword lists are adapted from DuckDuckGo's Android autofill service and web
// matching rules, Copyright (c) 2021 Duck Duck Go, Inc., Apache License 2.0. See
// android/THIRD_PARTY_NOTICES.md.
package io.github.mtdb.passmesh.autofill

import android.text.InputType

/** A field that passmesh fills, from the entry's field with the same [entryField] name. */
internal enum class LoginField(val entryField: String) {
    USERNAME("username"),
    PASSWORD("password"),
}

private val usernameHints = setOf("username", "emailaddress", "email")
private val passwordHints = setOf("password", "currentpassword", "passwordauto")

/** Declared uses that are never a login to fill, whatever the field is called. */
private val otherHints =
    setOf(
        "newpassword",
        "newusername",
        "onetimecode",
        "smsotpcode",
        "emailotpcode",
        "2faappotpcode",
    )

private val usernameName =
    Regex("e.?mail|user.?(name|id)|\\buser\\b|log.?in|identifier|account.?name")
private val notUsernameName =
    Regex("search|filter|subject|captcha|code|otp|phone|first.?name|last.?name")
private val passwordName = Regex("pass.?(word|wd|code|phrase)")
private val newPasswordName = Regex("new|confirm|re.?(enter|type)|repeat|update\\b")

private val passwordVariations =
    setOf(InputType.TYPE_TEXT_VARIATION_PASSWORD, InputType.TYPE_TEXT_VARIATION_WEB_PASSWORD)
private val emailVariations =
    setOf(
        InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS,
        InputType.TYPE_TEXT_VARIATION_WEB_EMAIL_ADDRESS,
    )

/**
 * The login field that [node] is, or null. What the app or page declares decides; names are only
 * used when it declares nothing. A field for a new password is never filled.
 */
internal fun loginField(node: ScreenNode<*>): LoginField? {
    val hints = declaredHints(node)
    return when {
        hints.any { it in otherHints } -> null
        hints.any { it in passwordHints } -> LoginField.PASSWORD
        hints.any { it in usernameHints } -> LoginField.USERNAME
        node.html != null -> htmlField(node, node.html)
        else -> nativeField(node)
    }
}

/** Autofill hints, the HTML autocomplete tokens and the browser's own classification. */
private fun declaredHints(node: ScreenNode<*>): List<String> {
    val html =
        node.html.orEmpty().filterKeys { it == "autocomplete" || it.endsWith("autofill-hints") }
    return (node.hints + html.values.flatMap { it.split(' ', ',') }).map { hint ->
        hint.lowercase().filter(Char::isLetterOrDigit)
    }
}

private fun htmlField(node: ScreenNode<*>, html: Map<String, String>): LoginField? =
    when (html["type"].orEmpty().lowercase()) {
        "password" -> currentPassword(node)
        "email" -> LoginField.USERNAME
        "",
        "text",
        "tel" -> namedUsername(node)
        else -> null
    }

private fun nativeField(node: ScreenNode<*>): LoginField? {
    if (node.inputType and InputType.TYPE_MASK_CLASS != InputType.TYPE_CLASS_TEXT) return null
    return when (node.inputType and InputType.TYPE_MASK_VARIATION) {
        in passwordVariations -> currentPassword(node)
        in emailVariations -> LoginField.USERNAME
        // Apps also use this variation to turn off suggestions in other fields.
        InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD ->
            if (passwordName in names(node)) currentPassword(node) else namedUsername(node)
        else -> namedUsername(node)
    }
}

private fun currentPassword(node: ScreenNode<*>): LoginField? =
    LoginField.PASSWORD.takeIf { newPasswordName !in names(node) }

private fun namedUsername(node: ScreenNode<*>): LoginField? {
    val names = names(node)
    return LoginField.USERNAME.takeIf { usernameName in names && notUsernameName !in names }
}

private fun names(node: ScreenNode<*>): String {
    val html = node.html.orEmpty()
    val attributes =
        listOf("name", "id", "label", "aria-label", "placeholder").mapNotNull(html::get)
    // An underscore is a word character, so "\b" would not see "login_user" as two words.
    return (node.names + attributes).joinToString(" ").lowercase().replace('_', ' ')
}

private operator fun Regex.contains(text: String): Boolean = containsMatchIn(text)
