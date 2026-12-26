package io.github.mtdb.passmesh.autofill

import android.app.assist.AssistStructure
import android.view.View
import android.view.autofill.AutofillId

/** The origin that a browser or a WebView reports for a node. Android gives no port. */
internal data class WebOrigin(val scheme: String?, val host: String)

/**
 * What detection needs from a node of another app's screen, without the values in it.
 *
 * [editable] nodes are visible text fields. [html] has the attributes of a web field in lower case,
 * and is null for a native one.
 */
internal class ScreenNode<T>(
    val id: T? = null,
    val editable: Boolean = false,
    val focused: Boolean = false,
    val hints: List<String> = emptyList(),
    val inputType: Int = 0,
    val names: List<String> = emptyList(),
    val html: Map<String, String>? = null,
    val origin: WebOrigin? = null,
    val children: List<ScreenNode<T>> = emptyList(),
)

/** The fields of one login. [webHost] is null for a native form, and else an HTTPS host. */
internal data class LoginForm<T>(val username: T?, val password: T?, val webHost: String?)

private class Candidate<T>(
    val id: T,
    val field: LoginField,
    val focused: Boolean,
    val origin: WebOrigin?,
)

/** Collects the login fields in screen order, each with the origin of its nearest web ancestor. */
private class Scan<T> {
    val candidates = mutableListOf<Candidate<T>>()

    /** The first origin on the screen, which is the top-level document's. */
    var topOrigin: WebOrigin? = null

    fun visit(node: ScreenNode<T>, inherited: WebOrigin?) {
        val origin = node.origin ?: inherited
        if (topOrigin == null) topOrigin = origin
        if (node.editable && node.id != null) {
            loginField(node)?.let {
                candidates += Candidate(node.id, it, node.focused, origin)
            }
        }
        node.children.forEach { visit(it, origin) }
    }
}

/**
 * The login form around the focused field, or null when there is none or its origin is unclear.
 *
 * Without a focused login field it is the first password's form: Android does not ask again when
 * the focus later moves to that password.
 */
internal fun <T> findLoginForm(root: ScreenNode<T>): LoginForm<T>? {
    val scan = Scan<T>().apply { visit(root, null) }
    val fields = scan.candidates
    val anchor =
        fields.firstOrNull { it.focused }
            ?: fields.firstOrNull { it.field == LoginField.PASSWORD }
            ?: return null
    val position = fields.indexOf(anchor)
    val isPassword = anchor.field == LoginField.PASSWORD
    val other =
        fields.getOrNull(if (isPassword) position - 1 else position + 1)?.takeIf {
            it.field != anchor.field
        }
    if (!hasClearOrigin(anchor, other, scan.topOrigin)) return null
    val (username, password) = if (isPassword) other to anchor else anchor to other
    return LoginForm(username?.id, password?.id, anchor.origin?.host)
}

/** A web form needs one HTTPS origin, which must be the top-level document's. */
private fun hasClearOrigin(
    anchor: Candidate<*>,
    other: Candidate<*>?,
    topOrigin: WebOrigin?,
): Boolean {
    if (other != null && other.origin != anchor.origin) return false
    val origin = anchor.origin ?: return true
    return origin.scheme == "https" && origin == topOrigin
}

/** Every window of [structure] under one root. No value on the screen is read. */
internal fun screenOf(structure: AssistStructure): ScreenNode<AutofillId> =
    ScreenNode(
        children =
            (0 until structure.windowNodeCount).map {
                screenNode(structure.getWindowNodeAt(it).rootViewNode, visible = true)
            }
    )

private fun screenNode(
    node: AssistStructure.ViewNode,
    visible: Boolean,
): ScreenNode<AutofillId> {
    val shown = visible && node.visibility == View.VISIBLE
    val html = node.htmlInfo
    return ScreenNode(
        id = node.autofillId,
        editable = shown && node.isEnabled && node.autofillType == View.AUTOFILL_TYPE_TEXT,
        focused = node.isFocused,
        hints = node.autofillHints.orEmpty().filterNotNull(),
        inputType = node.inputType,
        names = listOfNotNull(node.idEntry, node.hint),
        html =
            html
                ?.attributes
                .orEmpty()
                .associate { it.first.lowercase() to it.second.orEmpty() }
                .takeIf { html != null },
        origin =
            node.webDomain
                ?.takeIf { it.isNotEmpty() }
                ?.let {
                    WebOrigin(node.webScheme?.lowercase(), it.lowercase())
                },
        children = (0 until node.childCount).map { screenNode(node.getChildAt(it), shown) },
    )
}
