package io.github.mtdb.passmesh.autofill

import android.annotation.SuppressLint
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.IntentSender
import android.graphics.drawable.Icon
import android.service.autofill.Dataset
import android.service.autofill.Field
import android.service.autofill.InlinePresentation
import android.service.autofill.Presentations
import android.view.autofill.AutofillId
import android.view.autofill.AutofillValue
import android.widget.RemoteViews
import android.widget.inline.InlinePresentationSpec
import androidx.autofill.inline.UiVersions
import androidx.autofill.inline.v1.InlineSuggestionUi
import io.github.mtdb.passmesh.R
import io.github.mtdb.passmesh.ui.MainActivity

/**
 * The login fields of one screen of [packageName], as the service hands them to the fill screen.
 */
internal data class LoginRequest(
    val packageName: String,
    val webHost: String?,
    val ids: Map<LoginField, AutofillId>,
) {
    /** Writes every extra, even an absent one: the app that sends the intent could add it. */
    fun writeTo(intent: Intent): Intent =
        intent.putExtra(PACKAGE, packageName).putExtra(HOST, webHost).apply {
            LoginField.entries.forEach { putExtra(it.name, ids[it]) }
        }

    companion object {
        private const val PACKAGE = "package"
        private const val HOST = "host"

        fun of(packageName: String, form: LoginForm<AutofillId>): LoginRequest {
            val ids = buildMap {
                form.username?.let { put(LoginField.USERNAME, it) }
                form.password?.let { put(LoginField.PASSWORD, it) }
            }
            return LoginRequest(packageName, form.webHost, ids)
        }

        fun readFrom(intent: Intent): LoginRequest? {
            val packageName = intent.getStringExtra(PACKAGE) ?: return null
            val ids = buildMap {
                for (field in LoginField.entries) {
                    intent.getParcelableExtra(field.name, AutofillId::class.java)?.let {
                        put(field, it)
                    }
                }
            }
            if (ids.isEmpty()) return null
            return LoginRequest(packageName, intent.getStringExtra(HOST), ids)
        }
    }
}

/**
 * The row that Android shows, beside the field or in the [keyboard]. It is the same whether or not
 * an entry is linked.
 */
private fun datasetBuilder(
    context: Context,
    keyboard: InlinePresentationSpec? = null,
): Dataset.Builder {
    val row = RemoteViews(context.packageName, R.layout.autofill_row)
    val presentations = Presentations.Builder().setMenuPresentation(row)
    keyboard?.let { keyboardRow(context, it) }?.let(presentations::setInlinePresentation)
    return Dataset.Builder(presentations.build())
}

/** The row in the keyboard, or null if it wants a style that passmesh does not know. */
private fun keyboardRow(context: Context, spec: InlinePresentationSpec): InlinePresentation? {
    if (UiVersions.INLINE_UI_VERSION_1 !in UiVersions.getVersions(spec.style)) return null
    // Android opens this when the user holds the row, to show where it comes from.
    val about =
        PendingIntent.getActivity(
            context,
            0,
            Intent(context, MainActivity::class.java),
            PendingIntent.FLAG_IMMUTABLE,
        )
    val text = context.getString(R.string.autofill_row)
    val icon =
        Icon.createWithResource(context, R.drawable.ic_key)
            .setTint(context.getColor(R.color.autofill_icon))
    val content =
        InlineSuggestionUi.newContentBuilder(about)
            .setTitle(text)
            .setContentDescription(text)
            .setStartIcon(icon)
            .build()
    // Lint sees a private base class, but Android documents getSlice() for exactly this use.
    @SuppressLint("RestrictedApi") val slice = content.slice
    return InlinePresentation(slice, spec, false)
}

/** A dataset without values, which opens the fill screen when the user taps it. */
internal fun lockedDataset(
    context: Context,
    request: LoginRequest,
    authentication: IntentSender,
    keyboard: InlinePresentationSpec?,
): Dataset =
    datasetBuilder(context, keyboard)
        .setAuthentication(authentication)
        .apply { request.ids.values.forEach { setField(it, Field.Builder().build()) } }
        .build()

/** The dataset that Android fills at once. [values] has at least one of the requested fields. */
internal fun filledDataset(
    context: Context,
    request: LoginRequest,
    values: Map<LoginField, String>,
): Dataset =
    datasetBuilder(context)
        .apply {
            for ((field, id) in request.ids) {
                val value = values[field] ?: continue
                setField(id, Field.Builder().setValue(AutofillValue.forText(value)).build())
            }
        }
        .build()
