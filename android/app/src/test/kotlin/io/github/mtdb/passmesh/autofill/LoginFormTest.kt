package io.github.mtdb.passmesh.autofill

import android.text.InputType
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** A29 and A30: which fields are a login, and which web origins are refused. */
class LoginFormTest {
    private val text = InputType.TYPE_CLASS_TEXT
    private val secret = text or InputType.TYPE_TEXT_VARIATION_PASSWORD
    private val site = WebOrigin("https", "login.example.com")

    private fun native(
        id: String,
        inputType: Int = text,
        hints: List<String> = emptyList(),
        focused: Boolean = false,
    ) =
        ScreenNode(
            id = id,
            editable = true,
            focused = focused,
            hints = hints,
            inputType = inputType,
            names = listOf(id),
        )

    private fun web(
        id: String,
        type: String? = "text",
        focused: Boolean = false,
        origin: WebOrigin? = null,
        attributes: Map<String, String> = emptyMap(),
    ) =
        ScreenNode(
            id = id,
            editable = true,
            focused = focused,
            html = attributes + ("name" to id) + listOfNotNull(type?.let { "type" to it }),
            origin = origin,
        )

    private fun screen(vararg nodes: ScreenNode<String>, origin: WebOrigin? = null) =
        ScreenNode(origin = origin, children = nodes.toList())

    @Test
    fun findsANativeLogin() {
        val form = findLoginForm(screen(native("user_name", focused = true), native("pw", secret)))
        assertEquals(LoginForm("user_name", "pw", null), form)
    }

    @Test
    fun declaredHintsDecideOverNames() {
        assertEquals(LoginField.USERNAME, loginField(native("field1", hints = listOf("username"))))
        assertEquals(
            LoginField.USERNAME,
            loginField(native("field1", hints = listOf("emailAddress"))),
        )
        assertEquals(LoginField.PASSWORD, loginField(native("email", hints = listOf("password"))))
        assertNull(loginField(native("username", hints = listOf("smsOTPCode"))))
        assertEquals(
            LoginField.PASSWORD,
            loginField(
                web("x", attributes = mapOf("autocomplete" to "section-a current-password"))
            ),
        )
        assertEquals(
            LoginField.USERNAME,
            loginField(web("x", attributes = mapOf("ua-autofill-hints" to "USERNAME"))),
        )
    }

    @Test
    fun unrelatedFieldsAreNotALogin() {
        for (name in listOf("search_user", "first_name", "email_code", "otp", "comment")) {
            assertNull(name, loginField(native(name)))
            assertNull(name, loginField(web(name)))
        }
        for (type in listOf("search", "hidden", "number", "checkbox")) {
            assertNull(type, loginField(web("username", type)))
        }
        assertNull(loginField(native("pin", InputType.TYPE_CLASS_NUMBER or 0x10)))
    }

    @Test
    fun aVisiblePasswordVariationNeedsAName() {
        val visible = text or InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD
        assertEquals(LoginField.PASSWORD, loginField(native("password", visible)))
        assertEquals(LoginField.USERNAME, loginField(native("login_user", visible)))
        assertNull(loginField(native("notes", visible)))
    }

    @Test
    fun aNewPasswordIsNeverFilled() {
        assertNull(loginField(native("new_password", secret)))
        assertNull(loginField(native("confirm_password", secret)))
        assertNull(loginField(web("password_repeat", "password")))
        assertNull(
            loginField(web("pw", "password", attributes = mapOf("autocomplete" to "new-password")))
        )
        val change =
            screen(native("password", secret, focused = true), native("new_password", secret))
        assertEquals(LoginForm(null, "password", null), findLoginForm(change))
    }

    @Test
    fun usesTheFocusedForm() {
        val page =
            screen(
                web("email", "email"),
                web("username"),
                web("password", "password", focused = true),
                web("newsletter_email", "email"),
                origin = site,
            )
        assertEquals(LoginForm("username", "password", site.host), findLoginForm(page))
        // Only the field next to the focused one belongs to it.
        val apart = screen(native("email", focused = true), native("user_id"), native("pw", secret))
        assertEquals(LoginForm("email", null, null), findLoginForm(apart))
    }

    @Test
    fun withoutALoginInFocusTheFirstPasswordCounts() {
        val screen = screen(native("comment", focused = true), native("pw", secret))
        assertEquals(LoginForm(null, "pw", null), findLoginForm(screen))
        assertNull(findLoginForm(screen(native("comment", focused = true), native("email"))))
        assertNull(findLoginForm(screen()))
    }

    @Test
    fun fieldsThatCannotBeEditedAreIgnored() {
        val hidden = ScreenNode(id = "password", inputType = secret, names = listOf("password"))
        assertNull(findLoginForm(screen(hidden)))
    }

    @Test
    fun aWebFormNeedsHttps() {
        for (scheme in listOf("http", null, "file")) {
            val origin = WebOrigin(scheme, site.host)
            assertNull(
                findLoginForm(screen(web("pw", "password", focused = true), origin = origin))
            )
        }
    }

    @Test
    fun aFrameOfAnotherOriginIsRefused() {
        val other = WebOrigin("https", "evil.example.net")
        val frame = web("pw", "password", focused = true, origin = other)
        assertNull(findLoginForm(screen(frame, origin = site)))
        // The rest of the page does not matter, only the login's own fields.
        val page =
            screen(
                web("pw", "password", focused = true),
                web("ad", origin = other),
                origin = site,
            )
        assertEquals(LoginForm(null, "pw", site.host), findLoginForm(page))
    }

    @Test
    fun fieldsOfDifferentOriginsAreRefused() {
        val other = WebOrigin("https", "evil.example.net")
        val page =
            screen(
                web("username", focused = true, origin = site),
                web("password", "password", origin = other),
            )
        assertNull(findLoginForm(page))
        val mixed =
            screen(
                native("username", focused = true),
                web("password", "password", origin = site),
            )
        assertNull(findLoginForm(mixed))
    }
}
